"""Standalone template ZIP/XML checks only; no personal data, browser or school."""

import io
from pathlib import Path
import runpy
import unittest
from xml.etree import ElementTree as ET
import zipfile


ROOT = Path(__file__).resolve().parents[1]
PLUGIN = ROOT / "extensions" / "careersky-filler"
NS = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
EXPECTED_HEADERS = [
    "学号", "姓名", "新密码", "确认密码", "性别", "出生日期", "专业",
    "移动电话", "求职岗位", "岗位职责", "岗位要求",
]


class CareerskyTemplateTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.generator = runpy.run_path(str(PLUGIN / "make-template.py"))
        cls.raw = (PLUGIN / "template.xlsx").read_bytes()

    def setUp(self):
        self.archive = zipfile.ZipFile(io.BytesIO(self.raw))
        self.addCleanup(self.archive.close)
        self.main = self.xml("xl/worksheets/sheet1.xml")
        self.notes = self.xml("xl/worksheets/sheet2.xml")

    def xml(self, name):
        return ET.fromstring(self.archive.read(name))

    def rows(self, sheet):
        return [["".join(cell.itertext()) for cell in row.findall("s:c/s:is", NS)]
                for row in sheet.findall("s:sheetData/s:row", NS)]

    def test_zip_xml_package_and_sheet_names(self):
        self.assertIsNone(self.archive.testzip())
        self.assertEqual(len(self.archive.namelist()), 7)
        for name in self.archive.namelist():
            with self.subTest(part=name):
                self.xml(name)
        sheets = self.xml("xl/workbook.xml").findall("s:sheets/s:sheet", NS)
        self.assertEqual([sheet.get("name") for sheet in sheets], ["学生信息", "填写说明"])
        rels = self.xml("xl/_rels/workbook.xml.rels")
        self.assertEqual({rel.get("Target") for rel in rels},
                         {"worksheets/sheet1.xml", "worksheets/sheet2.xml", "styles.xml"})
        content_types = self.xml("[Content_Types].xml")
        overrides = {node.get("PartName") for node in content_types if node.get("PartName")}
        self.assertEqual(overrides, {"/xl/workbook.xml", "/xl/styles.xml",
                                     "/xl/worksheets/sheet1.xml", "/xl/worksheets/sheet2.xml"})

    def test_exact_eleven_headers_and_single_safe_example(self):
        rows = self.rows(self.main)
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0], EXPECTED_HEADERS)
        self.assertEqual(len(rows[0]), 11)
        self.assertEqual(len(rows[1]), 11)
        self.assertEqual(rows[1][:9], [
            "000000000000", "示例学生", "请填写新密码", "请填写新密码", "男", "1999-01-01",
            "示例专业", "00000000000", "示例求职岗位",
        ])
        self.assertIn("必须删除整条示例行", rows[1][9])
        self.assertIn("示例不可启动", rows[1][9])
        self.assertIn("不可提交", rows[1][10])
        for excluded in ("教育程度", "院系", "专业类别", "入学年份", "年级", "账号", "班级", "初始密码", "验证码", "短信码"):
            self.assertNotIn(excluded, rows[0])

    def test_all_values_text_leading_zeros_and_password_confirmation(self):
        styles = self.xml("xl/styles.xml").findall("s:cellXfs/s:xf", NS)
        for sheet in (self.main, self.notes):
            for cell in sheet.findall("s:sheetData/s:row/s:c", NS):
                with self.subTest(cell=cell.get("r")):
                    self.assertEqual(cell.get("t"), "inlineStr")
                    self.assertIsNone(cell.find("s:v", NS))
                    self.assertIsNone(cell.find("s:f", NS))
                    self.assertEqual(styles[int(cell.attrib["s"])].get("numFmtId"), "49")
        sample = dict(zip(EXPECTED_HEADERS, self.rows(self.main)[1]))
        self.assertEqual(sample["学号"], "0" * 12)
        self.assertEqual(sample["移动电话"], "0" * 11)
        self.assertEqual(sample["新密码"], sample["确认密码"])
        self.assertEqual(sample["新密码"], "请填写新密码")

    def test_freeze_widths_and_wrapped_text(self):
        for sheet, count in ((self.main, 11), (self.notes, 2)):
            pane = sheet.find("s:sheetViews/s:sheetView/s:pane", NS)
            assert pane is not None
            self.assertEqual(pane.get("state"), "frozen")
            self.assertEqual(pane.get("topLeftCell"), "A2")
            columns = sheet.findall("s:cols/s:col", NS)
            self.assertEqual(len(columns), count)
            self.assertTrue(all(float(col.attrib["width"]) >= 10 for col in columns))
            self.assertTrue(all(col.get("style") == "0" for col in columns))
        for style in self.xml("xl/styles.xml").findall("s:cellXfs/s:xf", NS):
            alignment = style.find("s:alignment", NS)
            assert alignment is not None
            self.assertEqual(alignment.get("wrapText"), "1")

    def test_safety_date_and_filename_instructions(self):
        notes = dict(self.rows(self.notes)[1:])
        required = {
            "示例不可启动": ["必须删除整条示例行", "无效占位文字"],
            "学生授权": ["学生明确授权", "一行一名学生", "学号同时作为登录账号"],
            "文本格式": ["固定 11 列"],
            "新密码 / 确认密码": ["必须完全一致", "包含字母及数字，6位以上", "敏感信息", "本地妥善保管"],
            "登录与验证码": ["初始登录密码不放 Excel", "不含验证码列或短信码列", "不得落入 Excel", "改密后不重试默认初始密码"],
            "出生日期": ["实际出生日期", "文本", "YYYY-MM-DD", "1999-01-01", "不强制为 2026-12-09"],
            "固定默认链": ["本科→工学/计算机类→保留默认年级→计算机与软件学院→Excel专业→唯一班级", "先选择教育程度“本科”", "再选专业类别", "入学年份不改", "专业按 Excel 精确文本选择"],
            "教育程度 / 院系": ["不设教育程度、院系列", "教育程度固定为本科", "院系固定为计算机与软件学院", "不允许从 Excel 改变这些全局默认"],
            "姓名 / 专业": ["精确文本", "不模糊匹配", "不使用统一默认专业"],
            "专业类别": ["不设专业类别列", "无需每行填写", "工学 / 计算机类", "固定类别：工学/计算机类", "不允许从 Excel 改变这个全局默认"],
            "入学年份 / 班级": ["不设入学年份、年级或班级列", "不在 Excel 填入学年份或班级", "入学年份不改", "保留网页默认年级", "唯一选项", "多个选项时必须暂停"],
            "文件根目录与文件名": ["文件根目录", "学号作为完整主文件名", ".doc / .docx / .pdf", "000000000000.docx", "不得附加姓名"],
            "文件唯一匹配": ["唯一匹配", "缺失或重复", "该行报错", "不扫描子目录", "不自动任选"],
            "禁止猜选附件": ["不得额外自动选择图片", "简历文件归属不明", "不得自动选择"],
        }
        for topic, phrases in required.items():
            for phrase in phrases:
                with self.subTest(topic=topic, phrase=phrase):
                    self.assertIn(phrase, notes[topic])

    def test_bundled_template_matches_reproducible_generator(self):
        self.assertEqual(self.generator["workbook_bytes"](), self.raw)
        self.assertEqual(self.generator["workbook_bytes"](), self.raw)
        self.assertEqual(self.generator["OUT"], PLUGIN / "template.xlsx")


if __name__ == "__main__":
    unittest.main()
