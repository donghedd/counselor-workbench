# -*- coding: utf-8 -*-
"""信息匹配：给上传的表格补上姓名 / 专业 / 班级，并列出没出现的带班学生。

用户确认的规则（务必保持）：
- 表格必须有「学号」列；
- **只在最前面新增缺失的列（缺什么补什么），原有列、原有顺序、原有值一律不动**；
- 学号不在带班范围（学生主表）内 → 补充的三列留空；
- 专业列 = 专业全称（软件工程 / 网络空间安全）；
- 班级列 = 专业全称 + 年级2位 + 班号2位，例如「软件工程202301」→「软件工程2301」、
  「网络空间202302」→「网络空间安全2302」，含义是「软件工程23级1班」；
- 是否包含全部同学按**学号集合**判断：重复出现、带班范围外的学号都不算；
- 有缺人时生成 Sheet2，只含 姓名 / 学号 / 专业 / 班级，按 班级、学号 排序。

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
# 补列顺序固定：姓名 → 专业 → 班级
BASE_FIELDS = [("姓名", NAME_ALIASES), ("专业", MAJOR_ALIASES), ("班级", CLASS_ALIASES)]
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
    """带班学生：学号 → {姓名, 学号, 专业, 班级}（专业/班级都是输出格式）。"""
    path = os.path.join(data_dir, STU_FILE)
    if not os.path.exists(path):
        raise ValueError("找不到学生主表，无法进行信息匹配")
    with open(path, encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))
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
        out[sid] = {"姓名": str(r.get("姓名") or "").strip(), "学号": sid,
                    "专业": major,
                    "班级": _class_label(major, str(r.get("班级") or "").strip())}
    return out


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


def match_file(fname, data, data_dir):
    """主入口：返回可直接 _json 的结果（xlsx 以 base64 传回前端下载）。"""
    header, rows = _read_grid(fname, data)
    sid_idx = _find_col(header, SID_ALIASES)
    if sid_idx is None:
        raise ValueError("表格里必须有「学号」列")
    roster = _roster(data_dir)
    add_cols = [label for label, aliases in BASE_FIELDS if _find_col(header, aliases) is None]

    out_header = add_cols + header
    widths = [{"姓名": 14, "专业": 22, "班级": 24}.get(c, 18) for c in add_cols] + [18] * len(header)
    out_rows = []
    seen = set()
    matched = 0
    out_scope = 0
    empty_sid = 0
    duplicate = 0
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
            if info:
                matched += 1
            else:
                out_scope += 1
        out_rows.append([(info.get(c, "") if info else "") for c in add_cols] + r)

    missing = [roster[s] for s in roster if s not in seen]
    missing.sort(key=lambda x: (x["班级"], x["学号"]))
    sheets = [{"name": "Sheet1", "header": out_header, "rows": out_rows, "widths": widths}]
    if missing:
        sheets.append({"name": "Sheet2", "header": SHEET2_HEADER,
                       "rows": [[m["姓名"], m["学号"], m["专业"], m["班级"]] for m in missing],
                       "widths": [14, 18, 22, 24]})
    raw = xlsx_io.write_xlsx(sheets)
    return {
        "ok": True,
        "filename": _out_name(fname),
        "data": base64.b64encode(raw).decode("ascii"),
        # Sheet2 名单同时回传一份，供「信息匹配」界面直接预览
        "missingList": [[m["姓名"], m["学号"], m["专业"], m["班级"]] for m in missing],
        "stats": {
            "added": add_cols,
            "rows": len(rows),
            "matched": matched,
            "outOfScope": out_scope,
            "emptySid": empty_sid,
            "duplicate": duplicate,
            "roster": len(roster),
            "missing": len(missing),
        },
    }
