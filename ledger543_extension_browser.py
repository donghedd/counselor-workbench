"""单worker扩展执行代理。不打开窗口、不导入Playwright、不允许任意RPC。"""
import copy
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import threading
from typing import Any

from ledger543_browser import BrowserValidationError, OutcomeUncertain, SessionExpired, SchoolBrowser, _activity_from_cards
from ledger543_extension import TASK_OPS, safe_extension_code

SAFE_MESSAGES = {
    "TARGET_AMBIGUOUS":"存在多个543页面，请在扩展弹窗选择正确的目标tab",
    "TARGET_CHANGED":"目标tab或文档已变化，请在原学校页面确认目标后重新连接",
    "ACCOUNT_UNREADABLE":"无法从学校页面读取工号，请确认学校已登录且工号正常显示",
    "ACCOUNT_CHANGED":"学校账号已变化，请核对账号后重新连接并预检",
    "ACTIVITY_CHANGED":"学校活动已变化，请核对当前启用活动后重新连接",
    "CONTROLS_CHANGED":"学校页面缺少预期表单控件或控件已变化，请保留现场供核对",
    "ROW_INVALID":"当前记录字段未通过学校表单校验，请核对Excel记录",
    "IMAGE_CHANGED":"选定图片与预检快照不一致，请重新预检图片",
    "SERIALIZATION_CHANGED":"学校实际序列化字段与预检不一致，已阻止继续写入",
    "FORM_CHANGED":"学校表单内容在核验后变化，已阻止继续写入",
    "ACTIVITY_UNREADABLE":"无法从学校页面识别活动信息，请核对学校活动列表",
    "ACTIVITY_AMBIGUOUS":"学校启用活动存在歧义，请人工确认活动后再连接",
    "OP_NOT_ALLOWED":"扩展收到不支持的任务操作，已停止执行",
    "SESSION_EXPIRED":"学校登录已失效，请在现有学校窗口手动完成登录",
    "STUDENT_MISMATCH":"学校检索的学号姓名不精确匹配，请核对学生信息",
    "STUDENT_RESULTS_INCOMPLETE":"学校学生检索结果不完整，无法证明唯一匹配",
    "FORM_NOT_EMPTY":"学校表单不是预期空表单，请保留现场供核对",
    "BINDING_CHANGED":"扩展连接与学校页面身份绑定已变化，请重新连接并预检",
    "PREFLIGHT_REQUIRED":"当前记录缺少完整学生预检证明，已停止执行",
    "PREPARED_REQUIRED":"当前提交缺少有效准备证明，已停止执行",
    "GUID_REUSED":"学校记录标识被重复使用，已阻止再次提交",
    "NAVIGATION_NOT_CONFIRMED":"未确认学校页面按预期完成导航，请保留当前页面供核对",
    "SCHOOL_OPERATION_FAILED":"学校页面操作未取得预期结果，请保留现场供核对",
    "COMMAND_EXPIRED":"扩展任务租约已过期，禁止自动重发",
    "WORKER_RESTARTED":"扩展后台在任务中重启，任务已停止，禁止自动重发",
    "RESULT_NOT_RESTORABLE":"扩展后台无法恢复该非写任务结果，请重新连接核验",
    "RESULT_TOO_LARGE":"学校任务结果超过安全大小限制，请拆分记录后预检",
    "WRITE_OUTCOME_UNKNOWN":"学校写入结果不明，必须到学校台账核对，禁止自动重试",
    "UNKNOWN_EXTENSION_ERROR":"扩展返回了无法识别的安全错误，已停止执行，请保留现场供核对",
}


def _reported_error(error_type, op, result):
    data = result.get("data") if isinstance(result, dict) else None
    code = safe_extension_code(data.get("code") if isinstance(data, dict) else None)
    prefix = "写入已授权，结果不明，禁止自动重试。" if op == "commit" else ""
    message = prefix + SAFE_MESSAGES[code] + " [" + code + "]"
    error = error_type(message)
    setattr(error, "safe_code", code)
    if op in TASK_OPS:
        setattr(error, "safe_op", op)
    setattr(error, "safe_ui_message", message)
    return error


def _key(row):
    return hashlib.sha256(json.dumps({k:v for k,v in row.items() if not k.startswith("_")},
                                    sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def _today():
    return dt.date.today()


def _activity_name_matches(name, card):
    """JS可返回推导学期名；两边有学期标识时不得用字符串包含掩盖冲突。"""
    semester = r"(20\d{2})年\s*(上|下)半年"
    bound_marker = re.search(semester, name)
    card_marker = re.search(semester, card["text"])
    if bound_marker and card_marker:
        return bound_marker.groups() == card_marker.groups()
    bound_name = re.sub(r"\s+", "", name)
    card_name = re.sub(r"\s+", "", card["name"])
    card_text = re.sub(r"\s+", "", card["text"])
    return bool(bound_name and card_name and
                (bound_name in card_name or card_name in bound_name or bound_name in card_text))


def _semester_activity(cards, today=None):
    """cards仅{id,text}：先唯一日期包含，再唯一当前学期；不按ID/最大日期猜测。"""
    today = _today() if today is None else today
    year = today.year - (1 if today.month == 1 else 0)
    marker = str(year) + "年" + ("上半年" if 2 <= today.month <= 7 else "下半年")
    enabled = []
    for card in cards:
        if not isinstance(card, dict) or not isinstance(card.get("text"), str):
            continue
        text = card["text"]
        if not re.search(r"启用", text) or re.search(r"未启用|停用|禁用", text):
            continue
        name = re.search(r"20\d{2}年[^\n]*?辅导员?工作记录", text)
        if not name or not re.fullmatch(r"\d+", str(card.get("id", ""))):
            continue
        parsed = None
        try:
            parsed = _activity_from_cards([card])
        except (BrowserValidationError, ValueError, TypeError, KeyError):
            pass  # 无可靠日期时仅可凭唯一学期文本选择，不伪造学校日期。
        enabled.append({"id":str(card["id"]), "name":name.group(0).strip(), "text":text, "parsed":parsed})
    containing = [card for card in enabled if card["parsed"] is not None and
                  card["parsed"]["start_date"] <= today.isoformat() <= card["parsed"]["end_date"]]
    candidates = containing if len(containing) == 1 else [card for card in enabled if marker in card["text"]]
    if len(candidates) != 1:
        raise _reported_error(BrowserValidationError, "connect", {"data":{"code":"ACTIVITY_AMBIGUOUS"}})
    return candidates[0]


class ExtensionBrowser:
    source = "extension"

    def __init__(self, broker, cancel_event, target=None, timeout: float = 120, expected_credential=None):
        self.broker = broker
        self.cancel = cancel_event
        self.target = copy.deepcopy(target)
        self.timeout = timeout
        self.expected_credential = expected_credential
        self.owner = threading.get_ident()
        self.job_id = None
        self.binding: Any = None
        self.verified = {}

    def _thread(self):
        if threading.get_ident() != self.owner:
            raise RuntimeError("扩展代理只能由所属worker线程调用")

    def _rpc(self, op, payload, asset=None):
        self._thread()
        if self.cancel.is_set() and op != "commit":
            raise BrowserValidationError("已在写入前取消")
        result = self.broker.request(self.job_id, op, payload, binding=self.binding, asset=asset,
                                     cancel_event=self.cancel, timeout=self.timeout)
        if not result.get("ok"):
            if op == "commit":
                return result
            raise _reported_error(BrowserValidationError, op, result)
        return result["data"]

    def _binding(self, value, allow_document_change=False):
        required = {"connection_id", "tab_id", "frame_id", "document_id", "origin", "account", "activity"}
        if not isinstance(value, dict) or set(value) != required:
            raise SessionExpired("扩展页面绑定结构无效")
        if (value["origin"] != "https://me.swpu.edu.cn" or type(value["tab_id"]) is not int or value["tab_id"] < 0
                or type(value["frame_id"]) is not int or value["frame_id"] < 0
                or any(not isinstance(value[k], str) or not 1 <= len(value[k]) <= 128 for k in ("connection_id", "document_id", "account"))
                or not re.fullmatch(r"[A-Za-z0-9_-]+", value["account"])):
            raise SessionExpired("学校账号或页面身份无法可靠识别")
        activity = value["activity"]
        if (not isinstance(activity, dict) or set(activity) != {"id", "name", "start_date", "end_date"}
                or any(not isinstance(v, str) or not v for v in activity.values())):
            raise BrowserValidationError("学校活动证明无效")
        try:
            if dt.date.fromisoformat(activity["end_date"]) < dt.date.fromisoformat(activity["start_date"]):
                raise ValueError()
        except ValueError:
            raise BrowserValidationError("学校活动日期无效") from None
        if self.binding:
            for key in required - ({"document_id"} if allow_document_change else set()):
                if value[key] != self.binding[key]:
                    raise SessionExpired("学校账号、活动、连接或页面身份已变化，拒绝继续")
        return copy.deepcopy(value)

    def open(self):
        self._thread()
        self.job_id = self.broker.begin_job(self.expected_credential)
        try:
            data = self._rpc("connect", {"target":self.target})
            binding = self._binding(data.get("binding"))
            if data.get("controls_ok") is not True:
                raise BrowserValidationError("学校表单控件不完整")
            cards = data.get("cards")
            if not isinstance(cards, list) or not 1 <= len(cards) <= 100:
                raise BrowserValidationError("学校活动列表无效")
            selected = _semester_activity(cards)
            activity = binding["activity"]
            if (activity["id"] != selected["id"] or not _activity_name_matches(activity["name"], selected)
                    or (selected["parsed"] is not None and any(
                        activity[key] != selected["parsed"][key] for key in ("start_date", "end_date")))):
                raise _reported_error(BrowserValidationError, "connect", {"data":{"code":"ACTIVITY_CHANGED"}})
            if self.target and any(binding[k] != self.target[k] for k in ("tab_id", "frame_id")):
                raise BrowserValidationError("连接结果不是用户选择的tab/frame/document")
            self.binding = binding
        except Exception:
            self.close()
            raise

    def is_open(self):
        self._thread()
        return bool(self.job_id and self.binding and self.broker.job_alive(self.job_id))

    def session_info(self):
        data = self._rpc("session", {})
        if data.get("controls_ok") is not True:
            raise SessionExpired("学校页面控件或登录状态已变化")
        self._binding(data.get("binding"))  # session必须只读、同document，不能破坏已填表单。
        return {"authenticated":True, "account":self.binding["account"], "activity":copy.deepcopy(self.binding["activity"])}

    def preflight(self, rows, activity):
        self._thread()
        if not self.binding or activity != self.binding["activity"]:
            raise SessionExpired("预检活动与连接不符")
        self.verified.clear()
        resolved = []
        for row in rows:
            SchoolBrowser._validate_row(row, activity)
            row_key = _key(row)
            students = []
            for index, (sid, name) in enumerate(zip(row["student_ids"], row["student_names"])):
                data = self._rpc("preflight_student", {"row_key":row_key, "index":index, "student_id":sid, "student_name":name})
                student = data.get("student")
                if (data.get("row_key") != row_key or type(data.get("index")) is not int or data["index"] != index
                        or not isinstance(student, dict) or len(json.dumps(student, ensure_ascii=False).encode()) > 16384
                        or str(student.get("studentid", "")) != sid or student.get("name") != name
                        or not isinstance(student.get("userid"), str) or not student["userid"]
                        or student["userid"] in {s["userid"] for s in students}):
                    raise BrowserValidationError("学校学号姓名不精确匹配或学生证明不唯一")
                students.append(copy.deepcopy(student))
            self.verified[row_key] = students
            # 全批预检阶段就拒绝过大的prepare，不能提交前几行才发现后续行超限。
            school_row = {k:copy.deepcopy(row[k]) for k in ("student_ids", "student_names", "talk_type", "date", "start_time", "end_time", "location", "topic", "content")}
            if len(json.dumps({"row":school_row, "students":students}, ensure_ascii=False).encode()) > 60 * 1024:
                raise BrowserValidationError("单条学校准备数据过大，请拆分记录（完整命令最多64KiB）")
            item = copy.deepcopy(row)
            item["_extension_row_key"] = row_key
            resolved.append(item)
        return resolved

    def _asset(self, row):
        path = Path(row["image"])
        expected = row["image_sha256"]
        def read():
            flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
            fd = os.open(str(path), flags)
            with os.fdopen(fd, "rb") as stream:
                raw = stream.read(10 * 1024 * 1024 + 1)
            if not raw or len(raw) > 10 * 1024 * 1024 or hashlib.sha256(raw).hexdigest() != expected:
                raise BrowserValidationError("图片快照变化，拒绝授权提交")
            return raw
        raw = read()
        mime = {".png":"image/png", ".jpg":"image/jpeg", ".jpeg":"image/jpeg", ".gif":"image/gif"}.get(path.suffix.lower())
        if not mime:
            raise BrowserValidationError("图片格式不支持")
        return {"asset_id":secrets.token_urlsafe(24), "filename":"photo" + path.suffix.lower(), "mime":mime,
                "size":len(raw), "sha256":expected, "read":read}

    def _serialized(self, data, row, students, guid):
        if not isinstance(data, dict):
            raise BrowserValidationError("学校序列化证明缺失")
        talk, topics = SchoolBrowser._validate_row(row, self.binding["activity"])
        expected = {"activityID":self.binding["activity"]["id"], "customguid":guid,
                    "StratTime":row["date"] + " " + row["start_time"] + ":00",
                    "EndTime":row["date"] + " " + row["end_time"] + ":00",
                    "HeartType":talk, "Address":row["location"], "HeartContent":row["content"]}
        if any(str(data.get(k, "")) != str(v) for k,v in expected.items()):
            raise BrowserValidationError("学校序列化内容、时间或活动身份与原记录不一致")
        if "typefalge" in data and str(data["typefalge"]) != "1":
            raise BrowserValidationError("学校序列化不是正式提交")
        selected = data.get("stuUserId")
        if isinstance(selected, str):
            selected = [s for s in re.split(r"[,;]", selected) if s]
        selected_topics = data.get("HeartTopicStr")
        if isinstance(selected_topics, str):
            selected_topics = [s.strip() for s in re.split(r"[,，、;；|]", selected_topics) if s.strip()]
        if (not isinstance(selected, list) or sorted(map(str, selected)) != sorted(s["userid"] for s in students)
                or not isinstance(selected_topics, list) or sorted(selected_topics) != sorted(topics)
                or not data.get("TimeStr")):
            raise BrowserValidationError("学校序列化学生、主题或时长与预检不一致")
        return expected

    @staticmethod
    def _proof(proof, expected, success=True):
        return (isinstance(proof, dict) and type(proof.get("status")) is int and proof["status"] == 200
                and proof.get("isok") is success and isinstance(proof.get("fields"), dict)
                and all(str(proof["fields"].get(k, "")) == str(v) for k,v in expected.items()))

    def submit(self, row, activity, on_commit):
        self._thread()
        row_key = row.get("_extension_row_key")
        if row_key != _key(row) or row_key not in self.verified or activity != self.binding["activity"]:
            raise BrowserValidationError("此记录未完成当前连接的学生预检")
        students = self.verified[row_key]
        asset = self._asset(row)
        school_row = {k:copy.deepcopy(row[k]) for k in ("student_ids", "student_names", "talk_type", "date", "start_time", "end_time", "location", "topic", "content")}
        data = self._rpc("prepare", {"row_key":row_key, "row":school_row, "students":students,
                         "asset":{k:v for k,v in asset.items() if k != "read"}}, asset=asset)
        binding = self._binding(data.get("binding"), allow_document_change=True)
        if (data.get("row_key") != row_key or not isinstance(data.get("prepared_id"), str)
                or not 1 <= len(data["prepared_id"]) <= 128 or not isinstance(data.get("customguid"), str)
                or not 1 <= len(data["customguid"]) <= 128):
            raise BrowserValidationError("学校准备证明无效")
        self.binding = binding
        expected = self._serialized(data.get("serialized"), row, students, data["customguid"])
        asset["read"]()  # 再验图片。core on_commit再验图片并原子写inflight。
        if self.cancel.is_set():
            raise BrowserValidationError("已在正式写入前取消")
        on_commit()
        self.verified.pop(row_key, None)
        try:
            result = self._rpc("commit", {"row_key":row_key, "prepared_id":data["prepared_id"],
                               "customguid":data["customguid"], "commit_grant":secrets.token_urlsafe(32)})
            identity = {k:expected[k] for k in ("activityID", "customguid")}
            final_identity = {**identity, "typefalge":"1", "StratTime":expected["StratTime"], "EndTime":expected["EndTime"]}
            if result.get("ok") is False:
                reject = result.get("data", {})
                if result.get("kind") == "rejected" and reject.get("stage") in ("add_check", "upload", "final"):
                    check = (final_identity if reject["stage"] == "final" else
                             {k:expected[k] for k in ("activityID", "StratTime", "EndTime")} if reject["stage"] == "add_check" else identity)
                    if self._proof(reject.get("proof"), check, False):
                        return {"isok":False}
                raise _reported_error(OutcomeUncertain, "commit", result)
            if (result.get("row_key") != row_key or result.get("isok") is not True
                    or not self._proof(result.get("upload"), identity)
                    or not self._proof(result.get("final"), final_identity)):
                raise OutcomeUncertain("学校上传或最终提交证明不完整，必须人工核对")
            return {"isok":True}
        except Exception as exc:
            if isinstance(exc, OutcomeUncertain):
                raise
            raise OutcomeUncertain("写入授权后连接中断或结果不明，禁止自动重试") from exc

    def close(self):
        self._thread()
        if self.job_id:
            self.broker.end_job(self.job_id)
        self.job_id = self.binding = None
        self.verified.clear()  # 仅解绑，不操作任何用户tab/window。
