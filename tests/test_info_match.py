# -*- coding: utf-8 -*-
"""信息匹配：Sheet2 未出现名单要带上本次「选择信息」勾选的列。"""
import base64
import csv
import io
import os
import tempfile
import unittest
import zipfile
from xml.etree import ElementTree as ET

import info_match
import xlsx_io

STUDENTS = [
    {"学号": "20230101", "姓名": "张三", "专业": "软件工程",
     "班级": "软件工程202301", "手机号": "13800000001"},
    {"学号": "20230102", "姓名": "李四", "专业": "网络空间",
     "班级": "网络空间202302", "手机号": "13800000002"},
    {"学号": "20230103", "姓名": "王五", "专业": "软件工程",
     "班级": "软件工程202301", "手机号": "13800000003"},
]


def _sheets(data_b64):
    z = zipfile.ZipFile(io.BytesIO(base64.b64decode(data_b64)))
    shared = xlsx_io._shared_strings(z)
    return [xlsx_io._grid_of(ET.fromstring(z.read(path)), shared)
            for _, path in xlsx_io._sheet_list(z)]


class InfoMatchSheet2Tests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        with open(os.path.join(self.tmp.name, info_match.STU_FILE), "w",
                  encoding="utf-8-sig", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(STUDENTS[0]))
            w.writeheader()
            w.writerows(STUDENTS)
        # 表格里只出现张三，其余两人应进 Sheet2
        self.src = xlsx_io.write_xlsx([{
            "name": "Sheet1", "header": ["学号", "分数"],
            "rows": [[STUDENTS[0]["学号"], "90"]], "widths": [18, 10]}])

    def tearDown(self):
        self.tmp.cleanup()

    def test_default_sheet2_keeps_four_columns(self):
        res = info_match.match_file("t.xlsx", self.src, self.tmp.name,
                                    fields=info_match.DEFAULT_FIELDS)
        self.assertEqual(res["missingHeader"], info_match.SHEET2_HEADER)
        sheets = _sheets(res["data"])
        self.assertEqual(sheets[1][0], info_match.SHEET2_HEADER)
        self.assertEqual(len(sheets[1]) - 1, 2)
        for row in sheets[1][1:]:
            self.assertEqual(len(row), 4)

    def test_selected_columns_appear_in_sheet2(self):
        header = info_match.SHEET2_HEADER + ["手机号"]
        res = info_match.match_file("t.xlsx", self.src, self.tmp.name,
                                    fields=info_match.DEFAULT_FIELDS + ["手机号"])
        self.assertEqual(res["missingHeader"], header)
        self.assertEqual(res["stats"]["selected"], info_match.DEFAULT_FIELDS + ["手机号"])
        sheets = _sheets(res["data"])
        self.assertEqual(sheets[1][0], header)
        by_sid = {row[1]: row for row in sheets[1][1:]}
        self.assertEqual(set(by_sid), {"20230102", "20230103"})
        self.assertEqual(by_sid["20230102"][4], "13800000002")
        self.assertEqual(by_sid["20230103"][4], "13800000003")
        # 界面预览数据与 Sheet2 完全一致
        self.assertEqual(res["missingList"], sheets[1][1:])

    def test_alias_columns_not_duplicated(self):
        # 主表里存在「学生姓名」这类别名列时，Sheet2 已有「姓名」不该再造一列
        path = os.path.join(self.tmp.name, info_match.STU_FILE)
        with open(path, "w", encoding="utf-8-sig", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(STUDENTS[0]) + ["学生姓名"])
            w.writeheader()
            for s in STUDENTS:
                w.writerow({**s, "学生姓名": s["姓名"]})
        res = info_match.match_file("t.xlsx", self.src, self.tmp.name,
                                    fields=["学生姓名", "姓名"])
        self.assertEqual(res["missingHeader"], info_match.SHEET2_HEADER)
        self.assertEqual(res["stats"]["selected"], ["学生姓名", "姓名"])


if __name__ == "__main__":
    unittest.main()
