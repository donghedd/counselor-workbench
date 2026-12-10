# -*- coding: utf-8 -*-
"""信息匹配：给上传的表格补上用户选择的信息列，并列出没出现的带班学生。

用户确认的规则（务必保持）：
- 表格必须有「学号」列；
- 可补的列 = 学生主表里真实存在的列（不含谈心谈话表），由前端「选择信息」勾选传入；
  默认仍是 姓名 / 专业 / 班级；
- **只在最前面新增「选中且原表缺失」的列（缺什么补什么），原有列、原有顺序、原有值一律不动**；
  原表已有同名列时不重复添加；
- 学号不在带班范围（学生主表）内 → 补充的列留空；
- 专业列 = 专业全称（软件工程 / 网络空间安全）；
- 班级列 = 专业全称 + 年级2位 + 班号2位，例如「软件工程202301」→「软件工程2301」、
  「网络空间202302」→「网络空间安全2302」，含义是「软件工程23级1班」；
- 其余列直接取学生主表原值；
- 是否包含全部同学按**学号集合**判断：重复出现、带班范围外的学号都不算；
- 有缺人时生成 Sheet2，固定含 姓名 / 学号 / 专业 / 班级，并追加本次「选择信息」勾选的其它列，按 班级、学号 排序；
- 结果统计同时给出「行」与「人」：**人数一律按学号去重**（重复学号 3 行其实是 1 人）；
  「重复学号」的行数取这些学号在原表里的全部出现行数（含首次），旧字段
  `duplicate` 仍保留「第 2 次起的行数」口径不变，供旧版前端兼容。

只用标准库 + 项目自带的 xlsx_io，不引入 openpyxl / pandas。
"""
import base64
import csv
import datetime
import io
import os
import re
import zipfile
from xml.etree import ElementTree as ET

import xlsx_io

STU_FILE = "01_学生主表.csv"
MAX_REQUEST = 20 * 1024 * 1024      # 请求体（含 base64）上限
MAX_BYTES = 12 * 1024 * 1024        # 原始表格上限

SID_ALIASES = {"学号", "学生学号", "学籍号"}
NAME_ALIASES = {"姓名", "学生姓名", "名字"}
MAJOR_ALIASES = {"专业", "专业名称"}
CLASS_ALIASES = {"班级", "班级名称", "行政班级"}
# 默认补列（未传 fields 时沿用旧行为）；其余列按学生主表原列名精确匹配
DEFAULT_FIELDS = ["姓名", "专业", "班级"]
FIELD_ALIASES = {"姓名": NAME_ALIASES, "专业": MAJOR_ALIASES, "班级": CLASS_ALIASES}
SHEET2_HEADER = ["姓名", "学号", "专业", "班级"]


def _clean(v):
    return str(v).strip().replace(" ", "").replace("\u3000", "")


def _find_col(header, aliases):
    for i, h in enumerate(header):
        if _clean(h) in aliases:
            return i
    return None


def _norm_sid(v):
    """学号归一：去空格/引号、去掉 Excel 数字转出来的 .0。"""
    s = str(v or "").strip().strip("'").strip()
    s = s.replace(" ", "").replace("\u3000", "").replace("\t", "")
    if re.match(r"^\d+\.0+$", s):
        s = s.split(".")[0]
    return s


def _major_full(row, major_set, prefix_map):
    """专业全称：主表「专业」列为准；值为「降级」等异常时用班级前缀反查全称。"""
    m = str(row.get("专业") or "").strip()
    cls = str(row.get("班级") or "").strip()
    prefix = re.sub(r"\d+$", "", cls).strip()
    if prefix and m and (m == prefix or m.startswith(prefix) or prefix.startswith(m)):
        return m
    if prefix:
        hit = prefix_map.get(prefix)
        if hit:
            return hit
        for cand in major_set:
            if cand.startswith(prefix):
                return cand
    return m or prefix


def _class_label(major, cls):
    """班级列 = 专业全称 + 年级2位 + 班号2位。

    软件工程202301 → 软件工程2301；网络空间202302（专业全称 网络空间安全）
    → 网络空间安全2302。解析不出年级/班号时退回原班级值。
    """
    major = (major or "").strip()
    cls = (cls or "").strip()
    m = re.search(r"(\d{4})(\d{2})$", cls)
    if m:
        tail = m.group(1)[-2:] + m.group(2)
    else:
        m = re.search(r"(\d{2})(\d{2})$", cls)
        tail = (m.group(1) + m.group(2)) if m else ""
    return (major + tail) if tail else (major or cls)


def _roster(data_dir):
    """带班学生：学号 → 完整行（姓名/学号/专业/班级为输出格式）；并返回主表可用列名。

    完整行让「选择信息」勾选的任意列都能按原列名取值；只有 姓名/专业/班级 会被
    格式化（专业全称、班级 = 专业全称+年级班号），其余列保持学生主表原值。
    """
    path = os.path.join(data_dir, STU_FILE)
    if not os.path.exists(path):
        raise ValueError("找不到学生主表，无法进行信息匹配")
    with open(path, encoding="utf-8-sig", newline="") as f:
        rd = csv.DictReader(f)
        columns = [str(c).strip() for c in (rd.fieldnames or []) if str(c).strip()]
        rows = list(rd)
    if not rows:
        raise ValueError("学生主表为空，无法进行信息匹配")
    major_set = sorted({str(r.get("专业") or "").strip() for r in rows} - {""})
    # 班级前缀 → 专业全称（用于「降级」这类专业列异常的学生）
    prefix_map = {}
    for r in rows:
        cls = str(r.get("班级") or "").strip()
        prefix = re.sub(r"\d+$", "", cls).strip()
        m = str(r.get("专业") or "").strip()
        if prefix and m and m != "降级" and (m == prefix or m.startswith(prefix)):
            prefix_map.setdefault(prefix, m)
    out = {}
    for r in rows:
        sid = _norm_sid(r.get("学号"))
        if not sid:
            continue
        major = _major_full(r, major_set, prefix_map)
        info = {str(k).strip(): str(v or "").strip() for k, v in r.items() if k}
        info["姓名"] = str(r.get("姓名") or "").strip()
        info["学号"] = sid
        info["专业"] = major
        info["班级"] = _class_label(major, str(r.get("班级") or "").strip())
        out[sid] = info
    return out, columns


def _read_grid(fname, data):
    """读取第一张工作表 → (表头, 二维行列表)。

    刻意保留原表头顺序、空列名列、以及比表头更长的行，确保「原有信息不变」。
    """
    if not data:
        raise ValueError("文件为空")
    if len(data) > MAX_BYTES:
        raise ValueError("表格过大（最多 12 MB）")
    if data[:2] == b"PK":
        z = zipfile.ZipFile(io.BytesIO(data))
        shared = xlsx_io._shared_strings(z)
        sheets = xlsx_io._sheet_list(z)
        if not sheets:
            raise ValueError("表格里没有工作表")
        grid = xlsx_io._grid_of(ET.fromstring(z.read(sheets[0][1])), shared)
    else:
        text = None
        for enc in ("utf-8-sig", "utf-8", "gb18030"):
            try:
                text = data.decode(enc)
                break
            except UnicodeDecodeError:
                continue
        if text is None:
            raise ValueError("无法识别文件编码，请另存为 UTF-8 CSV 或 .xlsx")
        grid = [[str(v).strip() for v in r] for r in csv.reader(io.StringIO(text))]
        grid = [r for r in grid if any(v for v in r)]
    if not grid:
        raise ValueError("表格里没有内容")
    header = [str(h).strip() for h in grid[0]]
    body = grid[1:]
    width = max([len(header)] + [len(r) for r in body]) if body else len(header)
    header = (header + [""] * width)[:width]
    rows = [(r + [""] * width)[:width] for r in body]
    return header, rows


def _out_name(fname):
    stem = os.path.splitext(os.path.basename(fname or "表格"))[0]
    stem = re.sub(r'[\\/:*?"<>|]', "_", stem).strip()[:40] or "表格"
    ts = datetime.datetime.now().strftime("%Y%m%d_%H%M")
    return "信息匹配_%s_%s.xlsx" % (stem, ts)


def match_file(fname, data, data_dir, fields=None):
    """主入口：返回可直接 _json 的结果（xlsx 以 base64 传回前端下载）。

    fields 为「选择信息」勾选的列名（默认 姓名/专业/班级）。只保留学生主表里
    真实存在、且不是匹配键「学号」的列；原表已有的列不重复添加。
    勾选的列同样会补到 Sheet2 的未出现名单里（基础 姓名/学号/专业/班级 始终保留）。
    """
    header, rows = _read_grid(fname, data)
    sid_idx = _find_col(header, SID_ALIASES)
    if sid_idx is None:
        raise ValueError("表格里必须有「学号」列")
    roster, roster_cols = _roster(data_dir)
    if fields is None:
        wanted = list(DEFAULT_FIELDS)
    else:
        if not isinstance(fields, (list, tuple)):
            raise ValueError("字段选择无效")
        wanted = []
        for col in fields:
            col = str(col).strip()
            # 学号是匹配键、不在主表里的列、重复项都忽略，避免凭空造列
            if not col or col == "学号" or col not in roster_cols or col in wanted:
                continue
            wanted.append(col)
    add_cols = [c for c in wanted
                if _find_col(header, FIELD_ALIASES.get(c, {c})) is None]

    out_header = add_cols + header
    widths = [{"姓名": 14, "专业": 22, "班级": 24}.get(c, 18) for c in add_cols] + [18] * len(header)
    out_rows = []
    seen = set()
    sid_counts = {}          # 学号 → 原表里出现的行数（用于「行/人」去重统计）
    matched = 0
    out_scope = 0
    empty_sid = 0
    duplicate = 0            # 旧口径：同一学号第 2 次起的行数，保留供旧版前端兼容
    matched_sids = set()
    out_scope_sids = set()
    for r in rows:
        sid = _norm_sid(r[sid_idx] if sid_idx < len(r) else "")
        info = roster.get(sid) if sid else None
        if not sid:
            empty_sid += 1
        else:
            if sid in seen:
                duplicate += 1
            else:
                seen.add(sid)
            sid_counts[sid] = sid_counts.get(sid, 0) + 1
            if info:
                matched += 1
                matched_sids.add(sid)
            else:
                out_scope += 1
                out_scope_sids.add(sid)
        out_rows.append([(info.get(c, "") if info else "") for c in add_cols] + r)

    # 「人」一律按学号去重：重复学号 3 行其实是 1 人。
    # 「重复学号」的「行」取这些学号在原表里的全部出现行数（含首次），
    # 与去重人数形成直观的 3行/1人；旧字段 duplicate 口径不变。
    dup_sids = [s for s, c in sid_counts.items() if c > 1]
    duplicate_rows = sum(sid_counts[s] for s in dup_sids)
    duplicate_persons = len(dup_sids)

    missing = [roster[s] for s in roster if s not in seen]
    missing.sort(key=lambda x: (x["班级"], x["学号"]))
    # Sheet2 = 基础识别列 + 本次「选择信息」勾选的其它列（按勾选顺序，去重）。
    # 基础 4 列始终保留，保证名单可用；勾选的是基础列别名（学生姓名/专业名称等）时不重复添加。
    s2_header = list(SHEET2_HEADER)
    for c in wanted:
        if c in s2_header or c in NAME_ALIASES or c in MAJOR_ALIASES or c in CLASS_ALIASES:
            continue
        s2_header.append(c)
    s2_widths = [14, 18, 22, 24] + [18] * (len(s2_header) - len(SHEET2_HEADER))
    missing_rows = [[m.get(c, "") for c in s2_header] for m in missing]
    sheets = [{"name": "Sheet1", "header": out_header, "rows": out_rows, "widths": widths}]
    if missing:
        sheets.append({"name": "Sheet2", "header": s2_header,
                       "rows": missing_rows, "widths": s2_widths})
    raw = xlsx_io.write_xlsx(sheets)
    return {
        "ok": True,
        "filename": _out_name(fname),
        "data": base64.b64encode(raw).decode("ascii"),
        # Sheet2 名单同时回传一份，供「信息匹配」界面直接预览
        "missingHeader": s2_header,
        "missingList": missing_rows,
        "stats": {
            "added": add_cols,
            "selected": wanted,
            "rows": len(rows),
            "matched": matched,
            "matchedPersons": len(matched_sids),
            "outOfScope": out_scope,
            "outOfScopePersons": len(out_scope_sids),
            "emptySid": empty_sid,
            "duplicate": duplicate,
            "duplicateRows": duplicate_rows,
            "duplicatePersons": duplicate_persons,
            "roster": len(roster),
            "missing": len(missing),
            "missingRows": len(missing),
        },
    }
