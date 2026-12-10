#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""仅用标准库生成职涯填写模板 v1；不读取学生数据、不连接网站。

用法：python3 extensions/careersky-filler/make-template.py
输出：本脚本同目录的 template.xlsx。示例行必须删除，不能用于启动填报。
"""

from pathlib import Path
from xml.sax.saxutils import escape
import io
import zipfile


OUT = Path(__file__).resolve().with_name("template.xlsx")
HEADERS = [
    "学号", "姓名", "新密码", "确认密码", "性别", "出生日期", "专业",
    "移动电话", "求职岗位", "岗位职责", "岗位要求",
]
EXAMPLE = [
    "000000000000", "示例学生", "请填写新密码", "请填写新密码", "男", "1999-01-01",
    "示例专业", "00000000000", "示例求职岗位",
    "示例岗位职责（必须删除整条示例行；示例不可启动填报）",
    "示例岗位要求（仅演示格式，不可提交）",
]
NOTES = [
    ["填写说明（契约 v1）", "要求"],
    ["示例不可启动", "“学生信息”第 2 行是安全示例，必须删除整条示例行后再填真实授权数据；示例不可启动填报、不可提交。“请填写新密码”是无效占位文字，不是可用密码。"],
    ["学生授权", "仅在获得学生明确授权后操作；一行一名学生，学号同时作为登录账号，不另设账号列。"],
    ["文本格式", "全部单元格按文本储存。学号、移动电话保留前导零；请勿转换成数字或科学计数法。固定 11 列，请勿增删、改名或调换表头。"],
    ["新密码 / 确认密码", "填写学生授权设置的新密码，两列必须完全一致。站点密码规则原文：包含字母及数字，6位以上。密码表含敏感信息，请仅在本地妥善保管，不上传公开位置、不随意转发。"],
    ["登录与验证码", "初始登录密码不放 Excel；本表不含验证码列或短信码列，验证码、短信码不得落入 Excel。默认初始密码仅用于首次登录，改密后不重试默认初始密码。"],
    ["性别", "仅填：男 / 女。"],
    ["出生日期", "填写学生实际出生日期的文本，格式 YYYY-MM-DD，例如 1999-01-01；不是操作日期，不强制为 2026-12-09 或任何固定日期。"],
    ["固定默认链", "按顺序操作：本科→工学/计算机类→保留默认年级→计算机与软件学院→Excel专业→唯一班级。必须先选择教育程度“本科”，再选专业类别；入学年份不改，保留网页默认年级；院系统一选择“计算机与软件学院”，专业按 Excel 精确文本选择。"],
    ["教育程度 / 院系", "不设教育程度、院系列；教育程度固定为本科，院系固定为计算机与软件学院，不允许从 Excel 改变这些全局默认。"],
    ["姓名 / 专业", "必须填写站点显示的精确文本，不模糊匹配、不自动猜测。专业按 Excel 填写，不使用统一默认专业。"],
    ["专业类别", "不设专业类别列，无需每行填写。所有学生统一点选网页“工学 / 计算机类”（固定类别：工学/计算机类）；不允许从 Excel 改变这个全局默认。"],
    ["入学年份 / 班级", "不设入学年份、年级或班级列，不在 Excel 填入学年份或班级。入学年份不改、保留网页默认年级；网页班级只有唯一选项时自动选择，有多个选项时必须暂停，不能猜选。"],
    ["移动电话", "填写学生授权使用的真实移动电话，按文本保留；示例 00000000000 不可用于提交。"],
    ["求职信息", "求职岗位、岗位职责、岗位要求由学生确认后如实填写，不把示例文字当作真实意向。"],
    ["文件根目录与文件名", "只在所选文件根目录匹配；以学号作为完整主文件名，扩展名仅限 .doc / .docx / .pdf。例如 000000000000.docx（仅示例），不得附加姓名或其他后缀。"],
    ["文件唯一匹配", "每名学生必须且只能唯一匹配一个文件；缺失或重复（包括同一学号同时有 .docx 和 .pdf）即该行报错，不扫描子目录、不自动任选。"],
    ["禁止猜选附件", "不得额外自动选择图片；简历文件归属不明时不得自动选择，应暂停核对。不得用其他学生文件替代。"],
]
COL_WIDTHS = [22, 18, 24, 24, 10, 18, 26, 20, 28, 52, 52]
MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
DOC_REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'


def col_letter(index):
    """Convert a zero-based column index to an Excel column reference."""
    result = ""
    index += 1
    while index:
        index, remainder = divmod(index - 1, 26)
        result = chr(65 + remainder) + result
    return result


def sheet_xml(rows, widths, sample=False):
    """Write inline strings with explicit text formatting, wrapping and freeze."""
    parts = [XML_DECL, f'<worksheet xmlns="{MAIN_NS}">',
             f'<dimension ref="A1:{col_letter(len(widths) - 1)}{len(rows)}"/>',
             '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" '
             'topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
             '</sheetView></sheetViews><sheetFormatPr defaultRowHeight="24"/><cols>']
    for index, width in enumerate(widths, 1):
        parts.append(f'<col min="{index}" max="{index}" width="{width}" '
                     'style="0" customWidth="1"/>')
    parts.append('</cols><sheetData>')
    for row_number, row in enumerate(rows, 1):
        style = 1 if row_number == 1 else (2 if sample else 0)
        height = 30 if row_number == 1 else (64 if sample else 60)
        parts.append(f'<row r="{row_number}" ht="{height}" customHeight="1">')
        for index, value in enumerate(row):
            ref = f"{col_letter(index)}{row_number}"
            parts.append(f'<c r="{ref}" t="inlineStr" s="{style}"><is>'
                         f'<t xml:space="preserve">{escape(value)}</t></is></c>')
        parts.append('</row>')
    parts.append('</sheetData></worksheet>')
    return "".join(parts)


def workbook_bytes():
    """Return a deterministic, standalone XLSX package containing only examples."""
    files = {
        "[Content_Types].xml": XML_DECL + (
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
            '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
            '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            '</Types>'
        ),
        "_rels/.rels": XML_DECL + (
            f'<Relationships xmlns="{REL_NS}"><Relationship Id="rId1" '
            f'Type="{DOC_REL_NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>'
        ),
        "xl/workbook.xml": XML_DECL + (
            f'<workbook xmlns="{MAIN_NS}" xmlns:r="{DOC_REL_NS}"><sheets>'
            '<sheet name="学生信息" sheetId="1" r:id="rId1"/>'
            '<sheet name="填写说明" sheetId="2" r:id="rId2"/>'
            '</sheets></workbook>'
        ),
        "xl/_rels/workbook.xml.rels": XML_DECL + (
            f'<Relationships xmlns="{REL_NS}">'
            f'<Relationship Id="rId1" Type="{DOC_REL_NS}/worksheet" Target="worksheets/sheet1.xml"/>'
            f'<Relationship Id="rId2" Type="{DOC_REL_NS}/worksheet" Target="worksheets/sheet2.xml"/>'
            f'<Relationship Id="rId3" Type="{DOC_REL_NS}/styles" Target="styles.xml"/>'
            '</Relationships>'
        ),
        "xl/styles.xml": XML_DECL + (
            f'<styleSheet xmlns="{MAIN_NS}"><fonts count="2">'
            '<font><sz val="11"/><name val="宋体"/></font>'
            '<font><b/><sz val="11"/><name val="宋体"/></font></fonts>'
            '<fills count="4"><fill><patternFill patternType="none"/></fill>'
            '<fill><patternFill patternType="gray125"/></fill>'
            '<fill><patternFill patternType="solid"><fgColor rgb="FFEAF1FF"/></patternFill></fill>'
            '<fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/></patternFill></fill></fills>'
            '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
            '<cellStyleXfs count="1"><xf numFmtId="49" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
            '<cellXfs count="3">'
            '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>'
            '<xf numFmtId="49" fontId="1" fillId="2" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>'
            '<xf numFmtId="49" fontId="0" fillId="3" borderId="0" xfId="0" applyNumberFormat="1" applyFill="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>'
            '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
        ),
        "xl/worksheets/sheet1.xml": sheet_xml([HEADERS, EXAMPLE], COL_WIDTHS, sample=True),
        "xl/worksheets/sheet2.xml": sheet_xml(NOTES, [30, 110]),
    }
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, content in files.items():
            # Fixed metadata makes the bundled artifact reproducible on regeneration.
            entry = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, content.encode("utf-8"))
    return output.getvalue()


def build(output=OUT):
    """Write the bundled template beside the script by default."""
    output = Path(output)
    output.write_bytes(workbook_bytes())
    return output


if __name__ == "__main__":
    path = build()
    print("written:", path)
    print("size:", path.stat().st_size)
