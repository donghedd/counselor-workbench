#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成 543 台账填写模板（含“填写示例”和“填写说明”两个辅助工作表）。

用法：
    python3 make-template.py            # 输出 template.xlsx（与本脚本同目录）

只使用 Python 标准库，不依赖 openpyxl。
"""

import os
import zipfile
from xml.sax.saxutils import escape

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "template.xlsx")

HEADERS = [
    "记录编号", "谈话类型", "学号", "学生姓名", "谈话日期",
    "开始时间", "结束时间", "谈话地点", "谈话主题", "谈话内容", "照片组",
]

# 示例数据：学号为合成号码，仅用于演示格式。
# 按使用习惯：均为一对一谈话、单条记录只填一个主题、照片组留空（用图片根目录）。
EXAMPLE = [
    [
        "示例-001", "一对一谈话", "000000000000", "示例学生", "2026-01-01",
        "10:00", "10:20", "线上", "学业指导",
        "（示例行，正式填报前请整行删除）说明学生近期情况、已做工作与后续安排。",
        "",
    ],
]

NOTES = [
    ["填写说明", ""],
    ["1. 一行 = 一条谈话记录。", "“记录编号”请自行编号，同一批内不能重复。"],
    ["2. 谈话类型：", "填“一对一谈话”。"],
    ["3. 学号 / 学生姓名：", "一人一条记录。"],
    ["4. 谈话日期格式：", "YYYY-MM-DD，不能填未来日期。"],
    ["5. 开始/结束时间：", "HH:MM，结束时间晚于开始时间，时长一般 5～30 分钟。"],
    ["6. 谈话主题：", "一条记录只填一个，可选：思想引领 / 校园安全 / 学业指导 / 生涯规划 / 心理健康 / 资助帮扶。"],
    ["7. 照片组：", "留空即可（从所选照片文件夹根目录里选图）。"],
    ["8. 支持的图片：", "png / jpg / jpeg / gif，单张不超过 10MB，每条记录上传 1 张。"],
    ["9. 除“照片组”外，其余各列均为必填。", "具体填写样子见“填写示例”工作表，照格式复制修改即可。"],
    ["10. 正式填报：", "在“台账”工作表里填写数据，示例工作表中的内容不会被导入。"],
]

COL_WIDTHS = [16, 14, 26, 20, 14, 10, 10, 24, 24, 62, 22]


def col_letter(idx):
    """0 -> A, 25 -> Z, 26 -> AA"""
    letters = ""
    idx += 1
    while idx:
        idx, rem = divmod(idx - 1, 26)
        letters = chr(65 + rem) + letters
    return letters


def cell_inline(ref, text, style=0):
    s = ' s="%d"' % style if style else ""
    if text == "":
        return ""
    return ('<c r="%s" t="inlineStr"%s><is><t xml:space="preserve">%s</t></is></c>'
            % (ref, s, escape(str(text))))


def sheet_xml(rows, widths, header_style=1, body_style=0, wrap_cols=(), freeze=True):
    parts = []
    parts.append('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>')
    parts.append('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">')
    if freeze:
        parts.append('<sheetViews><sheetView workbookViewId="0">'
                     '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
                     '</sheetView></sheetViews>')
    parts.append("<cols>")
    for i, w in enumerate(widths):
        parts.append('<col min="%d" max="%d" width="%d" customWidth="1"/>' % (i + 1, i + 1, w))
    parts.append("</cols>")
    parts.append("<sheetData>")
    for r, row in enumerate(rows, start=1):
        cells = []
        for c, value in enumerate(row):
            style = header_style if r == 1 and header_style else (
                body_style if (c in wrap_cols and not (r == 1)) else 0)
            cells.append(cell_inline("%s%d" % (col_letter(c), r), value, style))
        parts.append('<row r="%d">%s</row>' % (r, "".join(cells)))
    parts.append("</sheetData>")
    parts.append("</worksheet>")
    return "".join(parts)


def build():
    # 只有一张填报页：表头 + 一行示例（示例学号不可能存在，误留也会被预检拦下）
    sheet1_rows = [HEADERS] + EXAMPLE

    files = {}

    files["[Content_Types].xml"] = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        '</Types>'
    )

    files["_rels/.rels"] = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        '</Relationships>'
    )

    files["xl/workbook.xml"] = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        '<sheets>'
        '<sheet name="台账" sheetId="1" r:id="rId1"/>'
        '</sheets>'
        '</workbook>'
    )

    files["xl/_rels/workbook.xml.rels"] = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
        '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        '</Relationships>'
    )

    files["xl/styles.xml"] = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        '<fonts count="2">'
        '<font><sz val="11"/><name val="宋体"/></font>'
        '<font><b/><sz val="11"/><name val="宋体"/></font>'
        '</fonts>'
        '<fills count="3">'
        '<fill><patternFill patternType="none"/></fill>'
        '<fill><patternFill patternType="gray125"/></fill>'
        '<fill><patternFill patternType="solid"><fgColor rgb="FFEAF1FF"/><bgColor indexed="64"/></patternFill></fill>'
        '</fills>'
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
        '<cellXfs count="3">'
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
        '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1">'
        '<alignment vertical="top" wrapText="1"/></xf>'
        '</cellXfs>'
        '</styleSheet>'
    )

    files["xl/worksheets/sheet1.xml"] = sheet_xml(
        sheet1_rows, COL_WIDTHS, wrap_cols=(7, 8, 9))

    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return OUT


if __name__ == "__main__":
    path = build()
    print("written:", path)
    print("size:", os.path.getsize(path))