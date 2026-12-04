"""543 台账：模板下载、有界 Excel 检测与本地预览快照。

本模块导入时不创建目录，不连接学校页面。
"""
import base64
import copy
import csv
import datetime as dt
import hashlib
import io
import json
import math
import ntpath
import os
from pathlib import Path
import re
import secrets
import unicodedata
import zipfile
from xml.etree import ElementTree as ET

import xlsx_io

HEADERS_TALK = ["记录编号", "谈话类型", "学号", "学生姓名", "谈话日期", "开始时间", "结束时间",
                "谈话地点", "谈话主题", "谈话内容", "照片组"]
HEADERS = HEADERS_TALK
HEADERS_DORM = ["记录编号", "走访公寓", "走访寝室", "走访日期", "开始时间", "结束时间", "发现问题及开展工作", "照片组"]
HEADERS_FAMILY = ["记录编号", "学号", "学生姓名", "联系方式", "联系日期", "联系时间", "主要内容", "家长反馈", "照片组"]
KINDS = {"talk": HEADERS_TALK, "dorm": HEADERS_DORM, "family": HEADERS_FAMILY}
TOPICS = ("思想引领", "校园安全", "学业指导", "生涯规划", "心理健康", "资助帮扶")
MAX_XLSX = 10 * 1024 * 1024
MAX_IMAGE = 10 * 1024 * 1024
MAX_REQUEST = 15 * 1024 * 1024
MAX_ROWS = 1000
MAX_IMAGE_ENTRIES = 5000
IMAGE_SUFFIXES = (".png", ".jpg", ".jpeg", ".gif")
NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def _headers(kind):
    if not isinstance(kind, str) or kind not in KINDS:
        raise ValueError("台账类型必须为talk、dorm或family")
    return KINDS[kind]


def template_bytes(kind="talk"):
    # 只保留一张填报页；第一行数据作为填写示例。
    # 示例故意使用不可能存在的学号，即使忘记删除也会在预检/学生核对时被拦下，不会误提交。
    headers = _headers(kind)
    example = [
        "示例-001", "一对一谈话", "000000000000", "示例学生", "2026-01-01",
        "10:00", "10:20", "线上", "学业指导",
        "（示例行，正式填报前请整行删除）说明学生近期情况、已做工作与后续安排。",
        "",
    ]
    widths = [22, 20, 25, 25, 16, 14, 14, 25, 35, 60, 25]
    if kind == "dorm":
        example = ["示例-001", "弘毅居13号楼", "101;102", "2026-01-01", "21:00", "21:55",
                   "（示例行，正式填报前请整行删除）", ""]
        widths = [22, 25, 25, 16, 14, 14, 60, 25]
    elif kind == "family":
        example = ["示例-001", "000000000000", "示例学生", "电话", "2026-01-01", "16:05",
                   "（示例行，正式填报前请整行删除）", "（示例行，正式填报前请整行删除）", ""]
        widths = [22, 25, 25, 20, 16, 14, 60, 60, 25]
    return xlsx_io.write_xlsx([
        {"name": "543填报", "header": headers, "rows": [example], "widths": widths},
    ])


def _xml(raw):
    if b"<!DOCTYPE" in raw.upper() or b"<!ENTITY" in raw.upper():
        raise ValueError("Excel包含不支持的XML声明，请另存为普通.xlsx")
    return ET.fromstring(raw)


def read_workbook(name, data, kind="talk"):
    """不依赖通用网格展开，保留物理行号、学号字符串并拒绝公式/解压炸弹。"""
    headers = _headers(kind)
    if not str(name).lower().endswith(".xlsx"):
        raise ValueError("请使用下载的.xlsx模板（不支持旧版.xls、宏或CSV）")
    if not data or len(data) > MAX_XLSX:
        raise ValueError("Excel为空或超过10MiB，请拆分后导入")
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            infos = z.infolist()
            if (len(infos) > 250 or len({i.filename for i in infos}) != len(infos)
                    or sum(i.file_size for i in infos) > 40 * 1024 * 1024
                    or any(i.file_size > 20 * 1024 * 1024 or i.flag_bits & 1
                           or i.file_size > max(1024 * 1024, i.compress_size * 200) for i in infos)):
                raise ValueError("Excel压缩包过大、重复、加密或压缩比例异常，请另存或拆分")
            roots = {}
            for info in infos:
                if info.filename.endswith((".xml", ".rels")):
                    root = _xml(z.read(info))
                    if any(e.tag == NS + "f" for e in root.iter()):
                        raise ValueError("Excel含公式（包括无缓存公式），请复制并粘贴为值后导入")
                    roots[info.filename] = root
            wb = roots["xl/workbook.xml"]
            epoch1904 = any(e.attrib.get("date1904") in ("1", "true") for e in wb.iter(NS + "workbookPr"))
            sheets = xlsx_io._sheet_list(z)
            root = roots[sheets[0][1]]
            shared = []
            if "xl/sharedStrings.xml" in roots:
                for si in roots["xl/sharedStrings.xml"]:
                    shared.append("".join(e.text or "" for e in si.iter(NS + "t")))
            formats, styles = {}, []
            if "xl/styles.xml" in roots:
                sr = roots["xl/styles.xml"]
                for e in sr.iter(NS + "numFmt"):
                    formats[e.attrib["numFmtId"]] = e.attrib.get("formatCode", "")
                xf = sr.find(NS + "cellXfs")
                if xf is not None:
                    styles = [formats.get(e.attrib.get("numFmtId"), "") for e in xf]
            rows = []
            for pos, row in enumerate(root.iter(NS + "row"), 1):
                if pos > MAX_ROWS + 200:
                    raise ValueError("Excel行数过多（每批最多1000条），请拆分")
                rn = int(row.attrib.get("r", pos))
                values = {}
                for c in row:
                    if c.tag != NS + "c":
                        continue
                    m = re.fullmatch(r"([A-Z]{1,3})([0-9]{1,7})", c.attrib.get("r", ""))
                    if not m:
                        raise ValueError("Excel单元格坐标无效，请另存为.xlsx")
                    ci = 0
                    for ch in m[1]:
                        ci = ci * 26 + ord(ch) - 64
                    if ci > len(headers):
                        if xlsx_io._cell_value(c, shared).strip():
                            raise ValueError("Excel包含未知列，请使用原模板表头")
                        continue
                    if c.attrib.get("t") == "s":
                        v = c.find(NS + "v")
                        if v is None or v.text is None or not 0 <= int(v.text) < len(shared):
                            raise ValueError("Excel字符串索引无效，请另存为.xlsx")
                    if c.attrib.get("t") in ("e", "b"):
                        raise ValueError("Excel包含错误值或布尔值，请检查填写")
                    value = xlsx_io._cell_value(c, shared).strip()
                    numeric = c.attrib.get("t", "n") == "n" and bool(value)
                    style = int(c.attrib.get("s", "0"))
                    fmt = styles[style] if 0 <= style < len(styles) else ""
                    if numeric and headers[ci - 1] in ("记录编号", "学号") and re.fullmatch(r"0+", fmt):
                        value = str(int(value)).zfill(len(fmt))
                    values[ci - 1] = (value, numeric)
                if any(v[0] for v in values.values()):
                    rows.append((rn, [values.get(i, ("", False)) for i in range(len(headers))]))
            if not rows or [v[0] for v in rows[0][1]] != headers:
                raise ValueError("表头与543模板不一致或含未知表头，请重新下载模板，不要增删或改名")
            if len(rows) - 1 > MAX_ROWS:
                raise ValueError("每批最多1000条，请拆分Excel")
            return rows[1:], epoch1904
    except ValueError:
        raise
    except Exception:
        raise ValueError("无法读取Excel，文件可能损坏或不是标准.xlsx，请用Excel/WPS另存后重试") from None


def _date(value, numeric, epoch1904, label="谈话日期"):
    if numeric:
        n = float(value)
        if not math.isfinite(n) or n != int(n) or not 1 <= n <= 100000:
            raise ValueError(label + "应为不带时间的有效日期")
        value = ((dt.date(1904, 1, 1) if epoch1904 else dt.date(1899, 12, 30)) + dt.timedelta(days=n)).isoformat()
    try:
        d = dt.date.fromisoformat(value.replace("/", "-"))
    except ValueError:
        raise ValueError(label + "请用YYYY-MM-DD") from None
    if d > dt.date.today():
        raise ValueError(label + "不可为未来日期")
    return d.isoformat()


def _clock(value, numeric, require_five_minutes=True):
    if numeric:
        n = float(value)
        if not math.isfinite(n) or not 0 <= n < 1:
            raise ValueError("时间必须为同日的时分，不能包含日期")
        minutes = n * 1440
        whole_minutes = round(minutes)
        if whole_minutes >= 1440:
            raise ValueError("时间不能跨日")
        # 仅容忍Excel浮点表达误差，绝不将带秒时间截断或取整到分钟。
        if not math.isclose(minutes, whole_minutes, rel_tol=0, abs_tol=1e-7):
            raise ValueError("学校时间精确到分钟，请将秒设为00")
        clock = (dt.datetime.min + dt.timedelta(minutes=whole_minutes)).time()
    else:
        if not re.fullmatch(r"\d{1,2}:\d{2}(:\d{2})?", value):
            raise ValueError("时间请用HH:MM或HH:MM:SS")
        try:
            clock = dt.time.fromisoformat(value.zfill(5) if len(value) == 4 else value)
        except ValueError:
            raise ValueError("时间无效，请用HH:MM") from None
    if clock.second:
        raise ValueError("学校时间精确到分钟，请将秒设为00")
    if require_five_minutes and clock.minute % 5:
        raise ValueError("时间必须按 5 分钟填写（如 09:05）")
    return clock.isoformat(timespec="minutes")


def _parts(value):
    parts = [s.strip() for s in re.split("[;；]", value)]
    if not all(parts):
        raise ValueError("多选或学生列表不能有空项，请使用分号分隔")
    return parts


def fingerprint(row):
    fields = ("student_ids", "student_names", "talk_type", "date", "start_time", "end_time", "location", "topic", "content")
    value = {k: row[k] for k in fields}
    if row.get("kind") == "family":
        value["feedback"] = row["feedback"]
    # 学生/主题调换顺序不应绕过重复内容拦截。
    value["students"] = sorted(zip(value.pop("student_ids"), value.pop("student_names")))
    value["topic"] = sorted(value["topic"])
    return digest(canonical(value))


def group_path(root, group):
    if (ntpath.isabs(group) or ntpath.splitdrive(group)[0] or "\x00" in group
            or any(p in ("..", ".") for p in group.replace("\\", "/").split("/") if p)):
        raise ValueError("照片组只能是图片根目录内的相对子目录，不允许绝对路径或../")
    path = root.joinpath(*group.replace("\\", "/").split("/"))
    try:
        path.resolve(strict=True).relative_to(root)
    except (ValueError, OSError):
        raise ValueError("照片组不存在或符号链接越过图片根目录") from None
    if not path.is_dir():
        raise ValueError("照片组不是目录")
    return path


def image_hash(path, root):
    try:
        resolved = path.resolve(strict=True)
        resolved.relative_to(root)
        # O_NOFOLLOW堵住最后一层符号链接；再校验打开后的真实文件路径（Linux）。
        flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
        fd = os.open(str(path), flags)
        with os.fdopen(fd, "rb") as f:
            if Path("/proc/self/fd").exists():
                Path(os.path.realpath("/proc/self/fd/%d" % f.fileno())).relative_to(root)
            import stat
            st = os.fstat(f.fileno())
            if not stat.S_ISREG(st.st_mode) or st.st_size > MAX_IMAGE:
                raise ValueError("图片不是普通文件或超过10MiB")
            raw = f.read(MAX_IMAGE + 1)
        suffix = path.suffix.lower()
        valid = ((suffix == ".png" and raw.startswith(b"\x89PNG\r\n\x1a\n"))
                 or (suffix in (".jpg", ".jpeg") and raw.startswith(b"\xff\xd8\xff"))
                 or (suffix == ".gif" and raw[:6] in (b"GIF87a", b"GIF89a")))
        if not valid or len(raw) > MAX_IMAGE:
            raise ValueError("图片格式/文件头不匹配或超过10MiB")
        return digest(raw)
    except (OSError, ValueError):
        raise ValueError("图片不可用、格式无效、超过10MiB或路径越界：%s" % path.name) from None


def image_candidates(root, group):
    directory = group_path(root, group)
    paths = []
    for path in directory.iterdir():
        if len(paths) >= MAX_IMAGE_ENTRIES:
            raise ValueError("照片目录文件过多，请按照片组拆分（每组最多5000文件）")
        paths.append(path)
    found = []
    for path in sorted(paths):
        if path.suffix.lower() in IMAGE_SUFFIXES:
            found.append((str(path), image_hash(path, root)))
    if not found:
        raise ValueError("照片组中没有PNG/JPG/JPEG/GIF图片")
    return found


def _normalized(value):
    return unicodedata.normalize("NFC", value.strip())


def read_roster(path):
    """仅以本home名册成员确定核验范围，不从学号推断年级。"""
    try:
        students, rooms = {}, set()
        with Path(path).open(encoding="utf-8-sig", newline="") as f:
            reader = csv.DictReader(f)
            if (not reader.fieldnames or not {"学号", "姓名", "寝室号"}.issubset(reader.fieldnames)
                    or len(set(reader.fieldnames)) != len(reader.fieldnames)):
                raise ValueError
            for row in reader:
                sid, name = _normalized(row.get("学号") or ""), _normalized(row.get("姓名") or "")
                room = _normalized(row.get("寝室号") or "")
                if not sid or not name or not room or sid in students:
                    raise ValueError
                students[sid] = name
                # 外住标记/地址不代表可走访的楼栋-寝室登记。
                if re.fullmatch(r"[0-9]+-[0-9]+", room):
                    rooms.add(room)
        if not students:
            raise ValueError
        return students, rooms
    except (OSError, UnicodeError, csv.Error, ValueError):
        raise ValueError("学生名册不可用：缺失、空学号/姓名/寝室号、重复学号或格式错误，请检查学生主表") from None


def strict_image_inventory(root):
    """有界扫描整个选择根目录；不跟随任何符号链接。"""
    found, pending, count = {}, [root], 0
    while pending:
        directory = pending.pop()
        # 对每一层重新执行边界检查，避免递归绕过照片组校验。
        group_path(root, directory.relative_to(root).as_posix() if directory != root else "")
        with os.scandir(directory) as entries:
            for entry in entries:
                count += 1
                if count > MAX_IMAGE_ENTRIES:
                    raise ValueError("严格一致照片目录文件过多（整个根目录最多5000项）")
                path = Path(entry.path)
                if entry.is_symlink():
                    raise ValueError("严格一致照片目录不允许符号链接")
                if entry.is_dir(follow_symlinks=False):
                    pending.append(path)
                elif path.suffix.lower() in IMAGE_SUFFIXES:
                    found[str(path)] = image_hash(path, root)
    return found


def validate_rows(kind, name, data, root, *, roster, strict_images=False):
    """roster必须显式提供学生主表路径；独立调用不会读取仓库真实数据。"""
    if type(strict_images) is not bool:
        raise ValueError("strict_images必须为布尔值")
    headers = _headers(kind)
    source, epoch1904 = read_workbook(name, data, kind)
    rows, ids, contents, groups = [], set(), set(), {}
    roster_error = ""
    students, registered_rooms = {}, set()
    try:
        students, registered_rooms = read_roster(roster)
    except ValueError as exc:
        roster_error = str(exc)
    for rn, cells in source:
        fields = dict(zip(headers, cells))
        date_label = {"talk": "谈话日期", "dorm": "走访日期", "family": "联系日期"}[kind]
        start_label = "联系时间" if kind == "family" else "开始时间"
        row = {"kind": kind, "row_number": rn, "record_id": cells[0][0],
               "student_ids": [], "student_names": [], "date": fields[date_label][0],
               "start_time": fields[start_label][0], "end_time": fields.get("结束时间", ("", False))[0],
               "talk_type": {"talk": fields.get("谈话类型", ("", False))[0],
                             "dorm": "走访寝室", "family": "家校联系"}[kind],
               "location": "", "topic": [], "image": "", "status": "error", "message": ""}
        try:
            values = [c[0] for c in cells]
            if any(not v for v in values[:-1]):
                raise ValueError("除照片组外均为必填，请填写真实内容和稳定记录编号")
            if any(len(v) > 20000 for v in values) or len(values[0]) > 128:
                raise ValueError("单元格内容过长（编号最多128字符，其他最多20000）")
            rid = row["record_id"]
            if rid in ids:
                raise ValueError("记录编号重复")
            ids.add(rid)
            if roster_error:
                raise ValueError(roster_error)
            if kind in ("talk", "family"):
                row["student_ids"], row["student_names"] = _parts(fields["学号"][0]), _parts(fields["学生姓名"][0])
                if len(row["student_ids"]) != len(row["student_names"]):
                    raise ValueError("学号和学生姓名必须按分号一一对应")
                if len(set(row["student_ids"])) != len(row["student_ids"]):
                    raise ValueError("同条记录学号不能重复")
                if any(not re.fullmatch(r"[0-9A-Za-z_-]{1,40}", s) for s in row["student_ids"]):
                    raise ValueError("学号应为完整文本编号，不能是科学计数法或包含空格")
                count = len(row["student_ids"])
                if kind == "family" and count != 1:
                    raise ValueError("家校联系的学号和学生姓名各只能填写1个学生")
                if kind == "talk" and not ((values[1] == "一对一谈话" and count == 1)
                                            or (values[1] == "一对多谈话" and count >= 2)):
                    raise ValueError("谈话类型应为一对一谈话（1人）或一对多谈话（至少2人）")
                for sid, student_name in zip(row["student_ids"], row["student_names"]):
                    if _normalized(sid) not in students:
                        raise ValueError("学号不在本年级学生名册中，请核对学号和姓名")
                    if students[_normalized(sid)] != _normalized(student_name):
                        raise ValueError("学号与学生姓名不对应，请核对学生名册")
            date_value, date_numeric = fields[date_label]
            row["date"] = _date(date_value, date_numeric, epoch1904, date_label)
            row["start_time"] = _clock(*fields[start_label], require_five_minutes=kind == "dorm")
            if kind != "family":
                row["end_time"] = _clock(*fields["结束时间"], require_five_minutes=kind == "dorm")
                if row["end_time"] <= row["start_time"]:
                    raise ValueError("结束时间必须晚于开始时间且同日")
            if kind == "talk":
                row["topic"] = _parts(values[8])
                if len(set(row["topic"])) != len(row["topic"]) or any(t not in TOPICS for t in row["topic"]):
                    raise ValueError("主题必须从六个指定主题中选择，可用分号多选")
                row.update(location=values[7], content=values[9])
            elif kind == "dorm":
                row["topic"] = _parts(values[2])
                if len(set(row["topic"])) != len(row["topic"]):
                    raise ValueError("同条记录寝室不能重复")
                buildings = re.findall(r"([0-9]+)\s*(?:号楼|栋|幢|楼)", values[1])
                # 不猜测C区等名称与楼栋的关系，也不接受多楼栋歧义。
                if len(buildings) != 1 or len(re.findall(r"[0-9]+", values[1])) != 1:
                    raise ValueError("走访公寓必须包含唯一明确的数字楼栋号（如弘毅居13号楼）")
                if any(not re.fullmatch(r"[0-9]+", room)
                       or buildings[0] + "-" + room not in registered_rooms for room in row["topic"]):
                    raise ValueError("走访寝室中存在无本年级学生名册登记的寝室，请逐间核对楼栋和房号")
                row.update(location=values[1], content=values[6])
            else:
                if values[3] not in ("电话", "邮件", "面谈", "短信联系"):
                    raise ValueError("联系方式只能是 电话/邮件/面谈/短信联系")
                row.update(topic=[values[3]], content=values[6], feedback=values[7])
            row["image_group"] = values[-1]
            fp = fingerprint(row)
            if fp in contents:
                raise ValueError("内容重复（更换记录编号也不能重复记录）")
            contents.add(fp)
            row.update(fingerprint=fp, status="ready", message="预检通过，请核对记录与照片")
        except (ValueError, OSError, OverflowError) as exc:
            row["message"] = str(exc)
        rows.append(row)

    # 全批名单/寝室校验完成后才能选图，避免名单错误被随机选图掩盖。
    strict_error, inventory, used = "", {}, set()
    if strict_images:
        try:
            inventory = strict_image_inventory(root)
        except (ValueError, OSError) as exc:
            strict_error = str(exc)
    for row in rows:
        if row["status"] != "ready" or strict_error:
            continue
        try:
            group = row["image_group"]
            if group not in groups:
                groups[group] = image_candidates(root, group)
            candidates = groups[group]
            matching = [item for item in candidates if Path(item[0]).stem == row["record_id"]]
            if len(matching) > 1:
                raise ValueError("记录编号对应多张同名照片，存在歧义，请仅保留一张")
            if strict_images and not matching:
                raise ValueError("严格一致：记录编号在指定照片组中缺少同名图片")
            chosen = matching[0] if matching else secrets.choice(candidates)
            if strict_images and chosen[0] in used:
                raise ValueError("严格一致：同一照片不能被多条记录重用")
            used.add(chosen[0])
            row["image"], row["image_sha256"] = chosen
        except (ValueError, OSError) as exc:
            row.update(status="error", message=str(exc), image="")
    if strict_images:
        if not strict_error and set(inventory) != used:
            strict_error = "严格一致：整个照片根目录存在未一一对应的图片（额外图片、未引用照片组或缺图）"
        if strict_error or any(row["status"] == "error" for row in rows):
            message = strict_error or "严格一致：批次中存在错误，记录编号与图片必须严格一一对应"
            for row in rows:
                row.update(status="error", image="", message=(row["message"] + "；" + message
                           if row["status"] == "error" else message))
                row.pop("image_sha256", None)
            if not rows:
                return rows, [{"row_number": 0, "message": message}]
    errors = [{"row_number": row["row_number"], "message": row["message"]}
              for row in rows if row["status"] == "error"]
    return rows, errors


def atomic_write(path, raw):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + "." + secrets.token_hex(8) + ".tmp")
    try:
        with open(temp, "xb") as f:
            try:
                os.chmod(temp, 0o600)
            except OSError:
                pass
            f.write(raw)
            f.flush()
            os.fsync(f.fileno())
        os.replace(temp, path)
        if os.name != "nt":
            fd = os.open(str(path.parent), os.O_RDONLY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
    finally:
        if temp.exists():
            temp.unlink()


class Ledger543:
    """仅保存预检Excel快照，不维护全局任务或连接状态。"""

    def __init__(self, home=None):
        if home is None:
            from app_paths import APP_HOME
            home = APP_HOME
        self.directory = Path(home) / "data" / "ledger543"
        self.roster = Path(home) / "data" / "01_学生主表.csv"

    @staticmethod
    def public_rows(rows):
        keys = ("kind", "row_number", "record_id", "student_ids", "student_names", "date", "start_time", "end_time", "location", "topic", "image", "status", "message")
        return [{k: copy.deepcopy(row.get(k, "")) for k in keys} for row in rows]

    def create_preview(self, obj):
        strict_images = obj.get("strict_images", False)
        if type(strict_images) is not bool:
            raise ValueError("strict_images必须为布尔值")
        kind = obj.get("type", "talk")
        _headers(kind)
        encoded = obj.get("data", "")
        if not isinstance(encoded, str) or len(encoded) > MAX_REQUEST:
            raise ValueError("Excel上传过大")
        try:
            raw = base64.b64decode(encoded, validate=True)
        except Exception:
            raise ValueError("Excel数据不是有效base64") from None
        root = Path(str(obj.get("image_dir") or "")).expanduser()
        if not obj.get("image_dir") or not root.is_absolute():
            raise ValueError("请选择图片根目录（完整路径）")
        root = root.resolve(strict=True)
        if not root.is_dir():
            raise ValueError("图片根目录无效")
        rows, errors = validate_rows(kind, str(obj.get("name") or ""), raw, root,
                                     roster=self.roster, strict_images=strict_images)
        # 每类仅保存最新Excel快照；绝不经HTTP开放文件读取接口。
        atomic_write(self.directory / ("preview-%s.xlsx" % kind), raw)
        ready = sum(r["status"] == "ready" for r in rows)
        return {"ok": True, "preview_id": secrets.token_urlsafe(24),
                "rows": self.public_rows(rows), "errors": errors, "warnings": [],
                "summary": {"total": len(rows), "ready": ready, "errors": len(errors)},
                "image_dir": str(root)}


def service():
    return Ledger543()

