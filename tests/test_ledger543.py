"""仅D盘仓库隔离目录测试模板、Excel、照片与HTTP；不读真实data或C盘安装版。"""
import base64
import csv
import http.client
import io
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
import zipfile

import ledger543 as ledger
import xlsx_io


def workbook(rows=None, headers=None, kind="talk"):
    return xlsx_io.write_xlsx([{"name": "543填报", "header": headers or ledger.KINDS[kind],
                               "rows": rows if rows is not None else [record(kind=kind)]}])


def record(rid: object = "R-001", kind: object = "talk", **changes):
    if not isinstance(kind, str):
        raise ValueError("invalid kind")
    row = [rid, "一对一谈话", "001234", "测试学生", "2024-01-02", "09:00", "10:00",
           "办公室", "思想引领；学业指导", "本人如实填写的测试内容", ""]
    if kind == "dorm":
        row = [rid, "弘毅居13号楼", "101;102", "2024-01-02", "21:00", "21:55", "走访测试内容", ""]
    elif kind == "family":
        row = [rid, "001234", "测试学生", "电话", "2024-01-02", "16:05", "联系测试内容", "家长已知悉", ""]
    for key, value in changes.items():
        row[ledger.KINDS[kind].index(key)] = value
    return row


def edit_zip(raw, member, transform):
    result = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(raw)) as src, zipfile.ZipFile(result, "w", zipfile.ZIP_DEFLATED) as dst:
        for name in src.namelist():
            content = src.read(name)
            dst.writestr(name, transform(content) if name == member else content)
    return result.getvalue()


class Isolated(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="ledger543-test-", dir=Path(__file__).parent)
        self.home = Path(self.temp.name)
        self.photos = self.home / "pictures"
        self.photos.mkdir()
        (self.photos / "a.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"test image bytes")
        self.roster = self.home / "data" / "01_学生主表.csv"
        self.write_roster([
            ["001234", "测试学生", "13-310", "2023级", "已批准"],
            ["001", "甲", "13-101", "2023级", ""],
            ["002", "乙", "13-102", "2023级", ""],
            ["19990001", "测试学生", "8-101", "2023级", ""],
            ["003", "é 同学", "外住（测试地址）", "2023级", ""],
        ])

    def write_roster(self, rows):
        self.roster.parent.mkdir(parents=True, exist_ok=True)
        with self.roster.open("w", encoding="utf-8-sig", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["学号", "姓名", "寝室号", "班级", "外住_审批状态"])
            writer.writerows(rows)

    def tearDown(self):
        self.temp.cleanup()

    def manager(self):
        return ledger.Ledger543(self.home)

    def preview(self, manager, raw=None, kind="talk", **options):
        return manager.create_preview({"name": "test.xlsx", "data": base64.b64encode(raw or workbook(kind=kind)).decode(),
                                       "image_dir": str(self.photos), "type": kind, **options})


class ExcelTests(Isolated):
    def test_template_single_sheet_with_example_row(self):
        self.assertIs(ledger.HEADERS, ledger.HEADERS_TALK)
        self.assertEqual(len(ledger.read_workbook("template.xlsx", ledger.template_bytes())[0]), 1)
        self.check_template("talk", ledger.HEADERS_TALK)

    def check_template(self, kind, headers):
        raw = ledger.template_bytes(kind)
        rows, _ = ledger.read_workbook("template.xlsx", raw, kind)
        sheets = xlsx_io.read_sheets("template.xlsx", raw)
        self.assertEqual(len(sheets), 1)
        self.assertEqual(sheets[0][1], headers)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0][1][0][0], "示例-001")

    def test_dorm_template(self):
        self.check_template("dorm", ledger.HEADERS_DORM)

    def test_family_template(self):
        self.check_template("family", ledger.HEADERS_FAMILY)

    def test_text_ids_dates_topics_and_blank_physical_rows(self):
        raw = workbook([[], record(), [""] * len(ledger.HEADERS)])
        rows, errors = ledger.validate_rows("talk", "t.xlsx", raw, self.photos, roster=self.roster)
        self.assertEqual(errors, [])
        self.assertEqual(rows[0]["row_number"], 3)
        self.assertEqual(rows[0]["student_ids"], ["001234"])
        self.assertEqual(rows[0]["start_time"], "09:00")
        self.assertEqual(rows[0]["topic"], ["思想引领", "学业指导"])

    def test_numeric_excel_date_time(self):
        raw = workbook([record(**{"谈话日期": 45293, "开始时间": .375, "结束时间": 10 / 24})])
        rows, errors = ledger.validate_rows("talk", "t.xlsx", raw, self.photos, roster=self.roster)
        self.assertFalse(errors)
        self.assertEqual(rows[0]["date"], "2024-01-02")
        self.assertEqual(rows[0]["end_time"], "10:00")

    def test_1904_epoch(self):
        raw = workbook([record(**{"谈话日期": 1})])
        raw = edit_zip(raw, "xl/workbook.xml", lambda b: b.replace(b"<sheets>", b'<workbookPr date1904="1"/><sheets>'))
        rows, errors = ledger.validate_rows("talk", "t.xlsx", raw, self.photos, roster=self.roster)
        self.assertFalse(errors)
        self.assertEqual(rows[0]["date"], "1904-01-02")

    def test_talk_any_whole_minute(self):
        for field in ("开始时间", "结束时间"):
            for numeric in (False, True):
                for minute in (7, 5):
                    with self.subTest(field=field, numeric=numeric, minute=minute):
                        value = (9 * 60 + minute) / 1440 if numeric else "09:%02d" % minute
                        changes = {"开始时间": "09:00", field: value}
                        rows, errors = ledger.validate_rows(
                            "talk", "t.xlsx", workbook([record(**changes)]), self.photos, roster=self.roster)
                        self.assertEqual(errors, [])
                        self.assertEqual(rows[0]["status"], "ready")

    def test_numeric_ids_with_zero_format(self):
        raw = workbook([record(**{"学号": 1234})])
        raw = edit_zip(raw, "xl/styles.xml", lambda b: b.replace(b'<fonts count="3">', b'<numFmts count="1"><numFmt numFmtId="164" formatCode="000000"/></numFmts><fonts count="3">').replace(b'<xf numFmtId="0" fontId="0" fillId="0" borderId="1"', b'<xf numFmtId="164" fontId="0" fillId="0" borderId="1"'))
        rows, errors = ledger.validate_rows("talk", "t.xlsx", raw, self.photos, roster=self.roster)
        self.assertFalse(errors)
        self.assertEqual(rows[0]["student_ids"], ["001234"])

    def test_one_to_many_and_semicolon_correspondence(self):
        good = record(**{"谈话类型": "一对多谈话", "学号": "001;002", "学生姓名": "甲；乙"})
        rows, errors = ledger.validate_rows("talk", "t.xlsx", workbook([good]), self.photos, roster=self.roster)
        self.assertFalse(errors)
        self.assertEqual(rows[0]["student_ids"], ["001", "002"])
        self.assertEqual(rows[0]["student_names"], ["甲", "乙"])

    def test_row_errors(self):
        cases = [
            {"记录编号": ""}, {"谈话内容": ""}, {"谈话日期": "2999-01-01"},
            {"结束时间": "08:00"}, {"结束时间": "09:00"}, {"开始时间": "25:00"},
            {"开始时间": "09:00:01"},
            {"谈话主题": "未知主题"}, {"谈话主题": "学业指导;学业指导"},
            {"谈话类型": "一对多谈话"}, {"学号": "001;002", "学生姓名": "甲;乙"},
            {"谈话类型": "一对多谈话", "学号": "001;001", "学生姓名": "甲;甲"},
            {"谈话类型": "一对多谈话", "学号": "001;002", "学生姓名": "甲"},
            {"学号": "1.23E+14"}, {"学号": "001;"}, {"谈话日期": 45293.5}, {"开始时间": 1.5},
        ]
        for changes in cases:
            with self.subTest(changes=changes):
                rows, errors = ledger.validate_rows("talk", "t.xlsx", workbook([record(**changes)]), self.photos, roster=self.roster)
                self.assertEqual(len(errors), 1)
                self.assertEqual(rows[0]["status"], "error")

    def test_duplicate_id_or_content_rejected(self):
        for rows in ([record(), record()], [record(), record("R-002")]):
            with self.subTest(rows=rows):
                _, errors = ledger.validate_rows("talk", "t.xlsx", workbook(rows), self.photos, roster=self.roster)
                self.assertEqual(len(errors), 1)

    def test_unknown_header_and_invalid_files(self):
        headers = ledger.HEADERS[:]
        headers[0] = "错误编号"
        cases = [("a.xlsx", workbook(headers=headers)), ("a.xls", workbook()),
                 ("a.xlsx", b"bad zip"), ("a.xlsx", b"X" * (ledger.MAX_XLSX + 1))]
        for name, raw in cases:
            with self.subTest(name=name, size=len(raw)):
                with self.assertRaises(ValueError):
                    ledger.read_workbook(name, raw)

    def test_formulas_with_or_without_cache_rejected(self):
        for cell in (b'<f>1+1</f><v>2</v>', b'<f>NOW()</f>'):
            raw = edit_zip(workbook(), "xl/worksheets/sheet1.xml", lambda b: b.replace(b'<c r="A2"', b'<c r="A2"', 1).replace(b'<is><t xml:space="preserve">R-001</t></is>', cell))
            with self.subTest(cell=cell), self.assertRaisesRegex(ValueError, "公式"):
                ledger.read_workbook("t.xlsx", raw)

    def test_zip_bomb_and_xml_entity_rejected(self):
        raw = edit_zip(workbook(), "xl/worksheets/sheet1.xml", lambda b: b + b" " * (2 * 1024 * 1024))
        with self.assertRaisesRegex(ValueError, "压缩"):
            ledger.read_workbook("t.xlsx", raw)
        raw = edit_zip(workbook(), "xl/worksheets/sheet1.xml", lambda b: b'<!DOCTYPE x [<!ENTITY a "bad">]>' + b)
        with self.assertRaisesRegex(ValueError, "XML"):
            ledger.read_workbook("t.xlsx", raw)


class OtherKindTests(Isolated):
    def validate(self, kind, **changes):
        return ledger.validate_rows(kind, "t.xlsx", workbook([record(kind=kind, **changes)], kind=kind), self.photos, roster=self.roster)

    def assert_row_error(self, kind, **changes):
        rows, errors = self.validate(kind, **changes)
        self.assertEqual(rows[0]["status"], "error")
        self.assertEqual(errors, [{"row_number": 2, "message": rows[0]["message"]}])
        self.assertTrue(errors[0]["message"])

    def test_dorm_ready(self):
        rows, errors = self.validate("dorm")
        self.assertEqual(errors, [])
        self.assertEqual(rows[0]["status"], "ready")
        self.assertEqual(rows[0]["student_ids"], [])
        self.assertEqual(rows[0]["student_names"], [])
        self.assertEqual(rows[0]["talk_type"], "走访寝室")
        self.assertEqual(rows[0]["location"], "弘毅居13号楼")
        self.assertEqual(rows[0]["topic"], ["101", "102"])
        self.assertEqual(rows[0]["content"], "走访测试内容")

    def test_dorm_five_minute_grid(self):
        for field in ("开始时间", "结束时间"):
            for value in ("21:02", (21 * 60 + 2) / 1440):
                with self.subTest(field=field, value=value):
                    rows, errors = self.validate("dorm", **{field: value})
                    self.assertEqual(rows[0]["status"], "error")
                    self.assertEqual(errors, [{"row_number": 2,
                                               "message": "时间必须按 5 分钟填写（如 09:05）"}])

    def test_dorm_fullwidth_semicolon(self):
        rows, errors = self.validate("dorm", **{"走访寝室": "101；102"})
        self.assertEqual(errors, [])
        self.assertEqual(rows[0]["topic"], ["101", "102"])

    def test_dorm_missing_apartment(self):
        self.assert_row_error("dorm", **{"走访公寓": ""})

    def test_dorm_duplicate_rooms(self):
        self.assert_row_error("dorm", **{"走访寝室": "101；101"})

    def test_dorm_invalid_required_fields_and_times(self):
        for changes in ({"走访寝室": ""}, {"走访寝室": "101;"}, {"走访寝室": "101;;102"},
                        {"发现问题及开展工作": ""}, {"走访日期": "2999-01-01"},
                        {"走访日期": "not a date"}, {"开始时间": "21:00:01"},
                        {"结束时间": "21:00"}, {"结束时间": "00:01"}, {"结束时间": 1.5}):
            with self.subTest(changes=changes):
                self.assert_row_error("dorm", **changes)

    def test_family_ready(self):
        rows, errors = self.validate("family", **{"联系方式": "电话", "联系时间": "00:00:00"})
        self.assertEqual(errors, [])
        self.assertEqual(rows[0]["status"], "ready")
        self.assertEqual(rows[0]["student_ids"], ["001234"])
        self.assertEqual(rows[0]["student_names"], ["测试学生"])
        self.assertEqual(rows[0]["talk_type"], "家校联系")
        self.assertEqual(rows[0]["location"], "")
        self.assertEqual(rows[0]["topic"], ["电话"])
        self.assertEqual(rows[0]["start_time"], "00:00")
        self.assertEqual(rows[0]["end_time"], "")
        self.assertEqual(rows[0]["content"], "联系测试内容")
        self.assertEqual(rows[0]["feedback"], "家长已知悉")

    def test_family_sms_contact_method(self):
        rows, errors = self.validate("family", **{"联系方式": "短信"})
        self.assertEqual(rows[0]["status"], "error")
        self.assertEqual(errors, [{"row_number": 2,
                                   "message": "联系方式只能是 电话/邮件/面谈/短信联系"}])
        rows, errors = self.validate("family", **{"联系方式": "短信联系"})
        self.assertEqual(errors, [])
        self.assertEqual(rows[0]["status"], "ready")
        self.assertEqual(rows[0]["topic"], ["短信联系"])

    def test_family_multiple_students(self):
        for changes in ({"学号": "001;002", "学生姓名": "甲；乙"},
                        {"学号": "001;002"}, {"学生姓名": "甲；乙"}):
            with self.subTest(changes=changes):
                self.assert_row_error("family", **changes)

    def test_family_any_whole_minute(self):
        for numeric in (False, True):
            for minute in (2, 5):
                with self.subTest(numeric=numeric, minute=minute):
                    value = (16 * 60 + minute) / 1440 if numeric else "16:%02d" % minute
                    rows, errors = self.validate("family", **{"联系时间": value})
                    self.assertEqual(errors, [])
                    self.assertEqual(rows[0]["status"], "ready")
                    self.assertEqual(rows[0]["start_time"], "16:%02d" % minute)

    def test_family_missing_feedback(self):
        self.assert_row_error("family", **{"家长反馈": ""})

    def test_family_invalid_required_fields_and_time(self):
        for changes in ({"学号": ""}, {"学生姓名": ""}, {"学号": "1.23E+14"},
                        {"联系方式": ""}, {"主要内容": ""}, {"联系日期": "2999-01-01"},
                        {"联系时间": "16:02:01"}, {"联系时间": "25:00"}, {"联系时间": 1.5}):
            with self.subTest(changes=changes):
                self.assert_row_error("family", **changes)

    def test_numeric_dates_times_and_padded_student_id(self):
        for kind, changes, expected_time in (
                ("dorm", {"走访日期": 45293, "开始时间": .375, "结束时间": 10 / 24}, "09:00"),
                ("family", {"联系日期": 45293, "联系时间": .375, "学号": 1234}, "09:00")):
            with self.subTest(kind=kind):
                raw = workbook([record(kind=kind, **changes)], kind=kind)
                raw = edit_zip(raw, "xl/styles.xml", lambda b: b.replace(b'<fonts count="3">', b'<numFmts count="1"><numFmt numFmtId="164" formatCode="000000"/></numFmts><fonts count="3">').replace(b'<xf numFmtId="0" fontId="0" fillId="0" borderId="1"', b'<xf numFmtId="164" fontId="0" fillId="0" borderId="1"'))
                rows, errors = ledger.validate_rows(kind, "t.xlsx", raw, self.photos, roster=self.roster)
                self.assertEqual(errors, [])
                self.assertEqual(rows[0]["date"], "2024-01-02")
                self.assertEqual(rows[0]["start_time"], expected_time)
                if kind == "family":
                    self.assertEqual(rows[0]["student_ids"], ["001234"])

    def test_common_id_length_and_deduplication_rules(self):
        for kind in ("dorm", "family"):
            for changes in ({"记录编号": ""}, {"记录编号": "x" * 129},
                            {ledger.KINDS[kind][-2]: "x" * 20001}):
                with self.subTest(kind=kind, changes=changes):
                    self.assert_row_error(kind, **changes)
            for rid in ("R-001", "R-002"):
                with self.subTest(kind=kind, duplicate_id=rid):
                    raw = workbook([record(kind=kind), record(rid, kind=kind)], kind=kind)
                    rows, errors = ledger.validate_rows(kind, "t.xlsx", raw, self.photos, roster=self.roster)
                    self.assertEqual(rows[0]["status"], "ready")
                    self.assertEqual(len(errors), 1)

    def test_family_feedback_is_part_of_fingerprint(self):
        raw = workbook([record(kind="family"), record("R-002", kind="family", **{"家长反馈": "不同反馈"})], kind="family")
        rows, errors = ledger.validate_rows("family", "t.xlsx", raw, self.photos, roster=self.roster)
        self.assertEqual(errors, [])
        self.assertEqual([r["status"] for r in rows], ["ready", "ready"])

    def test_headers_must_match_selected_kind(self):
        for kind in ("dorm", "family"):
            with self.subTest(kind=kind), self.assertRaisesRegex(ValueError, "表头"):
                ledger.validate_rows(kind, "t.xlsx", workbook(), self.photos, roster=self.roster)


class RosterTests(Isolated):
    def test_identity_membership_and_exact_pair_for_all_student_kinds(self):
        for kind in ("talk", "family"):
            for sid, name, ready in (("001234", "测试学生", 1),
                                     ("19990001", "测试学生", 1),
                                     ("0001234", "测试学生", 0),
                                     ("001", "测试学生", 0),
                                     ("missing", "测试学生", 0),
                                     ("001234", "测试 学生", 0),
                                     ("003", "  e\u0301 同学  ", 1)):
                with self.subTest(kind=kind, expected_ready=ready):
                    raw = workbook([record(kind=kind, **{"学号": sid, "学生姓名": name})], kind=kind)
                    result = self.preview(self.manager(), raw, kind)
                    self.assertEqual(result["summary"]["ready"], ready)
                    self.assertEqual(result["rows"][0]["status"], "ready" if ready else "error")

    def test_every_student_in_multi_talk_is_checked_before_images(self):
        raw = workbook([record(**{"谈话类型": "一对多谈话", "学号": "001;missing", "学生姓名": "甲;乙"})])
        with patch.object(ledger, "image_candidates") as candidates, patch.object(ledger.secrets, "choice") as choice:
            result = self.preview(self.manager(), raw)
        self.assertEqual(result["summary"], {"total": 1, "ready": 0, "errors": 1})
        candidates.assert_not_called()
        choice.assert_not_called()

    def test_roster_missing_empty_and_duplicate_fail_closed_without_pii(self):
        for rows in ([], [["", "测试学生", "13-310"]], [["001234", "", "13-310"]],
                     [["001234", "测试学生", ""]],
                     [["001234", "测试学生", "13-310"], ["001234", "另一名字", "13-101"]]):
            self.write_roster(rows)
            for kind in ledger.KINDS:
                with self.subTest(kind=kind, roster_rows=len(rows)):
                    result = self.preview(self.manager(), kind=kind)
                    self.assertEqual(result["summary"]["ready"], 0)
                    message = result["rows"][0]["message"]
                    self.assertIn("名册不可用", message)
                    self.assertNotIn("001234", message)
                    self.assertNotIn("测试学生", message)
        self.roster.unlink()
        self.assertEqual(self.preview(self.manager())["summary"]["ready"], 0)

    def test_dorm_uses_each_registered_building_room_not_actual_residence(self):
        for apartment, room, ready in (("弘毅居13号楼", "310", 1),
                                        ("弘毅居13号楼", "999", 0),
                                        ("8号楼", "310", 0),
                                        ("修齐居C区", "310", 0),
                                        ("13号楼、8号楼", "310", 0),
                                        ("弘毅居13号楼", "310;999", 0),
                                        ("弘毅居13号楼", "310;101", 1),
                                        ("弘毅居13号楼", "测试地址", 0)):
            with self.subTest(apartment=apartment, room=room):
                raw = workbook([record(kind="dorm", **{"走访公寓": apartment, "走访寝室": room})], kind="dorm")
                result = self.preview(self.manager(), raw, "dorm")
                self.assertEqual(result["summary"]["ready"], ready)
                self.assertNotIn("实际在住", result["rows"][0]["message"])

    def test_1854_and_subminute_precision(self):
        for kind in ledger.KINDS:
            field = "联系时间" if kind == "family" else "开始时间"
            for value in ("18:54", (18 * 60 + 54) / 1440):
                changes = {field: value}
                if kind != "family":
                    changes["结束时间"] = "19:00"
                with self.subTest(kind=kind, numeric=isinstance(value, float)):
                    result = self.preview(self.manager(), workbook([record(kind=kind, **changes)], kind=kind), kind)
                    self.assertEqual(result["summary"]["ready"], int(kind != "dorm"))
        for kind in ("talk", "family"):
            field = "联系时间" if kind == "family" else "开始时间"
            for value in ("09:00:01", (9 * 3600 + 0.25) / 86400):
                result = self.preview(self.manager(), workbook([record(kind=kind, **{field: value})], kind=kind), kind)
                self.assertEqual(result["summary"]["ready"], 0)


class ImageTests(Isolated):
    def test_group_path_boundaries(self):
        outside = self.home / "outside"
        outside.mkdir()
        groups = ["../outside", "a/../../outside", "/absolute", "C:\\secret", "C:secret", "..\\outside"]
        if hasattr(os, "symlink"):
            try:
                (self.photos / "escape").symlink_to(outside, target_is_directory=True)
                groups.append("escape")
            except OSError:
                pass
        for group in groups:
            with self.subTest(group=group), self.assertRaises(ValueError):
                ledger.image_candidates(self.photos, group)

    def test_every_candidate_checked_not_only_chosen(self):
        (self.photos / "bad.jpg").write_bytes(b"not image")
        with self.assertRaisesRegex(ValueError, "bad.jpg"):
            ledger.image_candidates(self.photos, "")

    def test_oversized_and_spoofed_images(self):
        for raw in (b"GIF89a", b"\x89PNG\r\n\x1a\n" + b"x" * ledger.MAX_IMAGE):
            (self.photos / "bad.png").write_bytes(raw)
            with self.subTest(size=len(raw)), self.assertRaises(ValueError):
                ledger.image_candidates(self.photos, "")

    def test_preview_photo_selection_and_excel_snapshot(self):
        (self.photos / "b.jpg").write_bytes(b"\xff\xd8\xffmore")
        manager = self.manager()
        raw = workbook()
        p = self.preview(manager, raw)
        fixed = p["rows"][0]["image"]
        self.assertIn(fixed, [str(self.photos / "a.png"), str(self.photos / "b.jpg")])
        self.assertEqual((manager.directory / "preview-talk.xlsx").read_bytes(), raw)
        self.assertEqual(p["rows"][0]["kind"], "talk")
        self.assertEqual(p["rows"][0]["location"], "办公室")
        self.assertEqual(p["summary"], {"total": 1, "ready": 1, "errors": 0})
        self.assertNotIn("content", p["rows"][0])
        self.assertNotIn("fingerprint", p["rows"][0])

    def test_preview_summary_errors_and_latest_snapshot(self):
        manager = self.manager()
        self.preview(manager)
        raw = workbook([record(), record("R-002", **{"结束时间": "08:00"})])
        p = self.preview(manager, raw)
        self.assertEqual(p["summary"], {"total": 2, "ready": 1, "errors": 1})
        self.assertEqual(p["errors"][0]["row_number"], 3)
        self.assertEqual((manager.directory / "preview-talk.xlsx").read_bytes(), raw)

    def test_preview_kinds_have_separate_snapshots(self):
        manager = self.manager()
        snapshots = {}
        for kind in ledger.KINDS:
            with self.subTest(kind=kind):
                raw = workbook(kind=kind)
                snapshots[kind] = raw
                preview = self.preview(manager, raw, kind)
                self.assertEqual(preview["summary"], {"total": 1, "ready": 1, "errors": 0})
                self.assertEqual(preview["rows"][0]["kind"], kind)
                self.assertEqual((manager.directory / ("preview-%s.xlsx" % kind)).read_bytes(), raw)
        for kind in ledger.KINDS:
            self.assertEqual((manager.directory / ("preview-%s.xlsx" % kind)).read_bytes(), snapshots[kind])

    def test_preview_defaults_to_talk(self):
        obj = {"name": "t.xlsx", "data": base64.b64encode(workbook()).decode(), "image_dir": str(self.photos)}
        preview = self.manager().create_preview(obj)
        self.assertEqual(preview["rows"][0]["kind"], "talk")
        self.assertEqual(preview["summary"]["ready"], 1)

    def test_preview_rejects_invalid_upload_and_image_directory(self):
        obj = {"name": "t.xlsx", "data": base64.b64encode(workbook()).decode(),
               "image_dir": str(self.photos)}
        cases = [{"data": "not base64!"}, {"data": 123}, {"image_dir": ""},
                 {"type": "bogus"}, {"type": None}, {"type": []},
                 {"image_dir": "relative/path"}, {"image_dir": str(self.photos / "a.png")}]
        for changes in cases:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.manager().create_preview(dict(obj, **changes))

    def named_photo(self, relative="R-001.png", raw=b"\x89PNG\r\n\x1a\nimage"):
        path = self.photos / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(raw)
        return path

    def assert_strict_error(self, raw=None):
        result = self.preview(self.manager(), raw, strict_images=True)
        self.assertEqual(result["summary"]["ready"], 0)
        self.assertGreater(result["summary"]["errors"], 0)
        self.assertEqual(result["summary"]["errors"], len(result["errors"]))
        for row in result["rows"]:
            self.assertEqual(row["status"], "error")
            self.assertTrue(row["message"])
            self.assertEqual(row["image"], "")
        return result

    def test_exact_stem_priority_and_ambiguity_without_random_fallback(self):
        exact = self.named_photo()
        with patch.object(ledger.secrets, "choice") as choice:
            result = self.preview(self.manager())
        choice.assert_not_called()
        self.assertEqual(result["rows"][0]["image"], str(exact))
        self.named_photo("R-001.jpg", b"\xff\xd8\xffimage")
        with patch.object(ledger.secrets, "choice") as choice:
            result = self.preview(self.manager())
        choice.assert_not_called()
        self.assertEqual(result["summary"]["ready"], 0)
        self.assertIn("歧义", result["rows"][0]["message"])

    def test_stem_is_case_sensitive_and_not_numeric(self):
        self.named_photo("r-001.png")
        with patch.object(ledger.secrets, "choice", side_effect=lambda candidates: candidates[0]) as choice:
            self.preview(self.manager())
        choice.assert_called_once()
        (self.photos / "a.png").unlink()
        (self.photos / "r-001.png").unlink()
        self.named_photo("1.png")
        self.assert_strict_error(workbook([record("001")]))

    def test_non_strict_empty_group_only_checks_root_direct_files(self):
        self.named_photo("unused/nested/bad.png", b"bad")
        result = self.preview(self.manager())
        self.assertEqual(result["summary"]["ready"], 1)
        self.assertEqual(result["rows"][0]["image"], str(self.photos / "a.png"))

    def test_strict_missing_extra_ambiguous_and_nonimage(self):
        self.assert_strict_error()
        self.named_photo()
        self.assert_strict_error()  # a.png is an orphan, not silently ignored.
        (self.photos / "a.png").unlink()
        self.assertEqual(self.preview(self.manager(), strict_images=True)["summary"]["ready"], 1)
        self.named_photo("R-001.jpg", b"\xff\xd8\xffimage")
        self.assert_strict_error()
        (self.photos / "R-001.jpg").unlink()
        (self.photos / "R-001.png").unlink()
        self.named_photo("R-001.txt", b"not a photo")
        self.assert_strict_error()

    def test_strict_multilevel_group_correspondence_and_unreferenced_groups(self):
        (self.photos / "a.png").unlink()
        image = self.named_photo("A/B/R-001.png")
        raw = workbook([record(**{"照片组": "A/B"})])
        result = self.preview(self.manager(), raw, strict_images=True)
        self.assertEqual(result["summary"], {"total": 1, "ready": 1, "errors": 0})
        self.assertEqual(result["rows"][0]["image"], str(image))
        self.assert_strict_error(workbook([record(**{"照片组": "A"})]))
        self.named_photo("unreferenced/C/extra.png")
        self.assert_strict_error(raw)

    def test_strict_batch_ids_global_unique_and_no_image_reuse(self):
        (self.photos / "a.png").unlink()
        self.named_photo()
        raw = workbook([record(), record(**{"谈话内容": "不同内容"})])
        self.assert_strict_error(raw)
        self.named_photo("A/R-001.png")
        raw = workbook([record(), record(**{"谈话内容": "不同内容", "照片组": "A"})])
        self.assert_strict_error(raw)

    def test_strict_multiple_rows_bijection_across_groups(self):
        (self.photos / "a.png").unlink()
        first = self.named_photo()
        second = self.named_photo("A/B/R-002.gif", b"GIF89aimage")
        raw = workbook([record(), record("R-002", **{"谈话内容": "第二条不同内容", "照片组": "A/B"})])
        with patch.object(ledger.secrets, "choice") as choice:
            result = self.preview(self.manager(), raw, strict_images=True)
        choice.assert_not_called()
        self.assertEqual(result["summary"], {"total": 2, "ready": 2, "errors": 0})
        self.assertEqual([row["image"] for row in result["rows"]], [str(first), str(second)])

    def test_strict_all_candidates_security_and_bounded_scan(self):
        (self.photos / "a.png").unlink()
        self.named_photo()
        bad = self.named_photo("unused/bad.png", b"bad")
        self.assert_strict_error()
        bad.write_bytes(b"\x89PNG\r\n\x1a\n" + b"x" * ledger.MAX_IMAGE)
        self.assert_strict_error()
        bad.unlink()
        with patch.object(ledger, "MAX_IMAGE_ENTRIES", 1):
            self.assert_strict_error()
        outside = self.home / "outside"
        outside.mkdir()
        try:
            (self.photos / "escape").symlink_to(outside, target_is_directory=True)
        except (OSError, NotImplementedError):
            return
        self.assert_strict_error()

    def test_strict_flag_requires_real_boolean_and_empty_batch_orphan_fails(self):
        for invalid in (None, 0, 1, "false", "true", [], {}):
            with self.subTest(value=invalid), self.assertRaisesRegex(ValueError, "strict_images"):
                self.preview(self.manager(), strict_images=invalid)
        result = self.assert_strict_error(workbook([]))
        self.assertEqual(result["rows"], [])


class HTTPTests(Isolated):
    def setUp(self):
        super().setUp()
        import server
        from http.server import ThreadingHTTPServer
        self.server_module = server
        self.manager_instance = self.manager()
        self.home_patch = patch.object(server, "HERE", str(self.home))
        self.service_patch = patch.object(ledger, "service", return_value=self.manager_instance)
        self.home_patch.start()
        self.service_patch.start()
        self.http = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.http_thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.http_thread.start()

    def tearDown(self):
        self.http.shutdown()
        self.http.server_close()
        self.http_thread.join(2)
        self.home_patch.stop()
        self.service_patch.stop()
        super().tearDown()

    def request(self, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.http.server_port, timeout=5)
        conn.request(method, path, body=body, headers=headers or {})
        response = conn.getresponse()
        result = response.status, response.getheaders(), response.read()
        conn.close()
        return result

    def test_template_and_preview_protocol(self):
        status, headers, body = self.request("GET", "/api/ledger543/template")
        self.assertEqual(status, 200)
        rows = ledger.read_workbook("t.xlsx", body)[0]
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0][1][0][0], "示例-001")
        obj = {"name": "t.xlsx", "data": base64.b64encode(workbook()).decode(), "image_dir": str(self.photos)}
        status, _, body = self.request("POST", "/api/ledger543/preview", json.dumps(obj), {"Content-Type": "application/json"})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["summary"]["ready"], 1)

    def test_dorm_template_and_preview_protocol(self):
        status, headers, body = self.request("GET", "/api/ledger543/template?type=dorm")
        self.assertEqual(status, 200)
        self.assertTrue(body.startswith(b"PK"))
        self.assertEqual(len(ledger.read_workbook("t.xlsx", body, "dorm")[0]), 1)
        obj = {"type": "dorm", "name": "t.xlsx", "data": base64.b64encode(workbook(kind="dorm")).decode(),
               "image_dir": str(self.photos)}
        status, _, body = self.request("POST", "/api/ledger543/preview", json.dumps(obj), {"Content-Type": "application/json"})
        self.assertEqual(status, 200)
        result = json.loads(body)
        self.assertEqual(result["summary"]["ready"], 1)
        self.assertEqual(result["rows"][0]["kind"], "dorm")
        self.assertEqual(result["rows"][0]["location"], "弘毅居13号楼")
        self.assertEqual(result["rows"][0]["topic"], ["101", "102"])

    def test_family_and_explicit_talk_templates(self):
        for kind in ("family", "talk"):
            with self.subTest(kind=kind):
                status, _, body = self.request("GET", "/api/ledger543/template?type=" + kind)
                self.assertEqual(status, 200)
                self.assertTrue(body.startswith(b"PK"))
                self.assertEqual(len(ledger.read_workbook("t.xlsx", body, kind)[0]), 1)

    def test_invalid_kind_returns_400(self):
        for kind in ("bogus", ""):
            with self.subTest(kind=kind):
                status, _, body = self.request("GET", "/api/ledger543/template?type=" + kind)
                self.assertEqual(status, 400)
                self.assertFalse(json.loads(body)["ok"])
        status, _, body = self.request("POST", "/api/ledger543/preview", json.dumps({"type": "bogus"}),
                                       {"Content-Type": "application/json"})
        self.assertEqual(status, 400)
        self.assertFalse(json.loads(body)["ok"])

    def test_strict_http_public_rows_and_summary_agree(self):
        (self.photos / "a.png").unlink()
        (self.photos / "R-001.png").write_bytes(b"\x89PNG\r\n\x1a\nimage")
        obj = {"name": "t.xlsx", "data": base64.b64encode(workbook()).decode(),
               "image_dir": str(self.photos), "strict_images": True}
        for extra in (False, True):
            if extra:
                directory = self.photos / "unreferenced"
                directory.mkdir()
                (directory / "extra.jpg").write_bytes(b"\xff\xd8\xffimage")
            status, _, body = self.request("POST", "/api/ledger543/preview", json.dumps(obj),
                                           {"Content-Type": "application/json"})
            self.assertEqual(status, 200)
            result = json.loads(body)
            self.assertEqual(result["summary"], {"total": 1, "ready": int(not extra), "errors": int(extra)})
            self.assertEqual(result["summary"]["errors"], len(result["errors"]))
            row = result["rows"][0]
            self.assertEqual(row["status"], "error" if extra else "ready")
            self.assertTrue(row["message"])
            self.assertNotIn("content", row)
            self.assertNotIn("image_sha256", row)
            if extra:
                self.assertEqual(row["image"], "")
                self.assertEqual(row["message"], result["errors"][0]["message"])
        for invalid in (None, 1, "false", []):
            obj["strict_images"] = invalid
            status, _, body = self.request("POST", "/api/ledger543/preview", json.dumps(obj),
                                           {"Content-Type": "application/json"})
            self.assertEqual(status, 400)
            self.assertFalse(json.loads(body)["ok"])

    def test_http_roster_error_matches_public_row_and_summary(self):
        raw = workbook([record(**{"学号": "missing"})])
        obj = {"name": "t.xlsx", "data": base64.b64encode(raw).decode(), "image_dir": str(self.photos)}
        status, _, body = self.request("POST", "/api/ledger543/preview", json.dumps(obj),
                                       {"Content-Type": "application/json"})
        self.assertEqual(status, 200)
        result = json.loads(body)
        self.assertEqual(result["summary"], {"total": 1, "ready": 0, "errors": 1})
        self.assertEqual(result["rows"][0]["status"], "error")
        self.assertEqual(result["errors"][0]["message"], result["rows"][0]["message"])
        self.assertNotIn("missing", result["rows"][0]["message"])

    def test_origin_host_content_type_restrictions(self):
        port = self.http.server_port
        cases = [
            {"Content-Type": "text/plain"}, {"Content-Type": "application/x-www-form-urlencoded"},
            {"Content-Type": "application/json", "Origin": "https://evil.example"},
            {"Content-Type": "application/json", "Origin": "null"},
            {"Content-Type": "application/json", "Origin": "http://localhost:%s" % port},
            {"Content-Type": "application/json", "Host": "evil.example:%s" % port},
        ]
        for headers in cases:
            with self.subTest(headers=headers):
                status, _, body = self.request("POST", "/api/ledger543/preview", '{}', headers)
                self.assertIn(status, (403, 415))
                self.assertFalse(json.loads(body)["ok"])
                self.assertIn("error", json.loads(body))

    def test_same_origin_allowed_and_errors_json(self):
        port = self.http.server_port
        headers = {"Content-Type": "application/json; charset=utf-8", "Origin": "http://127.0.0.1:%s" % port}
        status, _, body = self.request("POST", "/api/ledger543/preview", '{}', headers)
        self.assertEqual(status, 400)
        self.assertIn("error", json.loads(body))
        for raw in ("not json", "[]"):
            status, _, body = self.request("POST", "/api/ledger543/preview", raw, headers)
            self.assertEqual(status, 400)
            self.assertFalse(json.loads(body)["ok"])

    def test_private_runtime_files_never_downloadable(self):
        directory = self.home / "data" / "ledger543"
        directory.mkdir(parents=True)
        (directory / "preview.xlsx").write_text("private")
        for method, path in (("GET", "/data/ledger543/preview.xlsx"), ("HEAD", "/data/ledger543/preview.xlsx"),
                             ("GET", "/data/%6cedger543/"), ("GET", "/data/../data/ledger543/preview.xlsx")):
            with self.subTest(method=method, path=path):
                status, _, body = self.request(method, path)
                self.assertEqual(status, 403)
                self.assertNotEqual(body, b"private")


if __name__ == "__main__":
    unittest.main()
