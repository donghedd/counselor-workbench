"""543 school-ledger adapter. All Playwright calls belong to one worker thread.

No browser is installed, no credentials are stored here, and preflight performs
only GETs and the school's read-only student-search POST. Never retry submit
after OutcomeUncertain: the caller must reconcile the school ledger manually.
"""
from __future__ import annotations

import copy
import hashlib
import json
import re
import threading
from datetime import date, datetime
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse
from ledger543 import lifecycle_diagnostic


class BrowserValidationError(RuntimeError):
    """A known validation failure; no final record was accepted."""


class SessionExpired(RuntimeError):
    """Login is required, or the school account has changed."""


class OutcomeUncertain(RuntimeError):
    """A write may have happened. Automatic retry is forbidden."""


class BrowserDependencyMissing(BrowserValidationError):
    """Python/打包依赖缺失；调用方按源码/冻结包给出受控提示。"""


class BrowserCleanupError(BrowserValidationError):
    """清理未明确完成，本次不得继续启动相同profile。"""


BASE = "https://me.swpu.edu.cn"
ROOT = "/studentwork/InstructorWorkApply/"
TOPICS = ("思想引领", "校园安全", "学业指导", "生涯规划", "心理健康", "资助帮扶")


def _activity_from_cards(cards):
    """Use displayed enable status and explicit calendar dates, never numeric IDs."""
    activities = []
    for card in cards:
        text = card.get("text", "")
        if not re.search(r"启用", text) or re.search(r"未启用|停用|禁用", text):
            continue
        name = re.search(r"20\d{2}年[^\n]*?辅导员?工作记录", text)
        if not name:
            continue
        years = set(re.findall(r"(20\d{2})\s*(?:年|年度)", text))
        # Full ISO/Chinese ranges may include the year at both ends.
        clock = r"(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?"
        full = re.search(
            r"(20\d{2})[年/.-](\d{1,2})[月/.-](\d{1,2})日?" + clock + r"\s*[~～至—–-]\s*"
            r"(20\d{2})[年/.-](\d{1,2})[月/.-](\d{1,2})日?", text)
        short = re.search(r"(\d{1,2})月(\d{1,2})日?" + clock + r"\s*[~～至—–-]\s*(\d{1,2})月(\d{1,2})日?", text)
        try:
            if full:
                nums = list(map(int, full.groups()))
                start, end = date(*nums[:3]), date(*nums[3:])
            elif short and len(years) == 1:
                year = int(next(iter(years)))
                m1, d1, m2, d2 = map(int, short.groups())
                start, end = date(year, m1, d1), date(year, m2, d2)
            else:
                raise ValueError("活动日期不完整")
            if end < start:
                raise ValueError("活动结束日期早于开始日期")
        except ValueError as exc:
            raise BrowserValidationError("启用活动缺少可靠日期范围，拒绝猜测：" + text) from exc
        activities.append({"id": str(card["id"]), "name": name.group(0).strip(),
                           "start_date": start.isoformat(), "end_date": end.isoformat()})
    if not activities:
        raise BrowserValidationError("没有可明确识别日期范围的启用辅导员工作记录活动")
    activities.sort(key=lambda a: (a["start_date"], a["end_date"]), reverse=True)
    latest = activities[0]
    tied = [a for a in activities if (a["start_date"], a["end_date"]) ==
            (latest["start_date"], latest["end_date"])]
    if len({a["id"] for a in tied}) != 1:
        raise BrowserValidationError("存在日期相同的多个启用活动，请人工确认")
    return latest


def _account_from_text(text):
    matches = set(re.findall(r"(?:辅导员工号|教工号|工号)\s*[:：]?\s*([A-Za-z0-9_-]+)", text))
    return next(iter(matches)) if len(matches) == 1 else ""


def _fingerprint(row):
    data = {k: v for k, v in row.items() if k != "_ledger543"}
    return hashlib.sha256(json.dumps(data, sort_keys=True, ensure_ascii=False,
                                     default=str).encode()).hexdigest()


class SchoolBrowser:
    def __init__(self, profile_dir, cancel_event):
        self.profile_dir = str(Path(profile_dir).resolve())
        self.cancel_event = cancel_event
        self._owner = threading.get_ident()
        self._playwright: Any = None
        self.context: Any = None
        self.page: Any = None
        self._verified = {}
        self._session_cache: dict | None = None
        self._in_commit = False

    def _thread(self):
        if threading.get_ident() != self._owner:
            raise RuntimeError("SchoolBrowser 的全部方法必须在同一 worker 线程调用")

    def _cancel(self):
        self._thread()
        if not self._in_commit and self.cancel_event is not None and self.cancel_event.is_set():
            raise BrowserValidationError("任务已取消（尚未开始下一次提交）")

    def open(self):
        self._cancel()
        if self.is_open():
            return
        if self.context is not None or self._playwright is not None:
            self.close()  # 失败即停止，不能在同一次操作里冒险重启相同profile。
        stage = "adapter.import"
        try:
            try:
                from playwright.sync_api import sync_playwright  # type: ignore[import-not-found]
            except ImportError as exc:
                raise BrowserDependencyMissing("缺少Playwright浏览器组件") from exc
            stage = "adapter.start"
            self._playwright = sync_playwright().start()
            stage = "adapter.profile"
            Path(self.profile_dir).mkdir(parents=True, exist_ok=True)
            stage = "adapter.launch"
            for channel in ("msedge", "chrome", None):
                options = {"user_data_dir": self.profile_dir, "headless": False}
                if channel:
                    options["channel"] = channel
                try:
                    self.context = self._playwright.chromium.launch_persistent_context(**options)
                    break
                except Exception as exc:
                    # A locked profile or launch crash must not be hidden by switching browsers.
                    if not re.search(r"not found|doesn't exist|not exist|distribution.*not", str(exc), re.I):
                        raise BrowserValidationError("浏览器启动失败，请检查专用窗口或配置目录占用") from exc
            if self.context is None:
                raise BrowserValidationError("未找到Edge、Chrome或兼容Chromium，不会自动安装浏览器")
            stage = "adapter.page"
            self.page = self.context.pages[0] if self.context.pages else self.context.new_page()
            self.page.set_default_timeout(15000)
            self.page.set_default_navigation_timeout(30000)
            stage = "adapter.navigate"
            self._goto(ROOT + "Index")
        except Exception as exc:
            lifecycle_diagnostic(Path(self.profile_dir).parent, stage, exc)
            try:
                self.close()
            except Exception:
                # close自身记录清理异常，但绝不能覆盖原始start/mkdir/launch/goto异常。
                pass
            raise

    def is_open(self):
        """仅owner线程、无导航；不把缓存authenticated当作窗口存活。"""
        self._thread()
        if self.context is None or self.page is None or self.page.is_closed():
            return False
        browser = self.context.browser
        return browser is None or browser.is_connected()

    def inspect_window(self):
        """只读本实例已有窗口/DOM/活动缓存；不启动、关闭、刷新或导航。"""
        self._thread()
        if not self.is_open():
            return {"browser_state": "closed", "browser_open": False, "authenticated": False}
        if not self._logged_in():
            return {"browser_state": "opened_awaiting_login", "browser_open": True, "authenticated": False}
        snapshot = self.page.evaluate("""() => ({
          url: location.href, text: document.body.innerText,
          activityID: window.activityID, customguid: window.customguid
        })""")
        account = _account_from_text(snapshot.get("text", ""))
        result = {"browser_state": "opened_awaiting_activity", "browser_open": True,
                  "authenticated": True, "account": account, "activity": {}}
        if self._session_cache and account and account == self._session_cache.get("account"):
            activity = self._session_cache.get("activity") or {}
            parsed = urlparse(snapshot.get("url", ""))
            if (parsed.hostname == "me.swpu.edu.cn" and
                    parsed.path.lower() == (ROOT + "HeartAdd").lower() and
                    parse_qs(parsed.query).get("acid") == [str(activity.get("id"))] and
                    str(snapshot.get("activityID", "")) == str(activity.get("id"))):
                result.update(browser_state="opened_authenticated", activity=copy.deepcopy(activity))
        return result

    def _goto(self, path):
        self._cancel()
        if self.page is None:
            raise BrowserValidationError("请先打开学校浏览器")
        response = self.page.goto(BASE + path, wait_until="domcontentloaded")
        if response is not None and response.status in (401, 403):
            raise SessionExpired("学校登录已失效或无访问权限")

    def _logged_in(self):
        parsed = urlparse(self.page.url)
        if parsed.hostname != "me.swpu.edu.cn" or re.search(r"login|signin|cas/", parsed.path, re.I):
            return False
        return not self.page.locator('input[type="password"]').count()

    def session_info(self):
        self._cancel()
        if self.page is None:
            raise BrowserValidationError("请先打开学校浏览器")
        # Login polling must never reload CAS or clear a partially typed login.
        if not self._logged_in():
            self._verified.clear()
            self._session_cache = None
            return {"authenticated": False, "account": "", "activity": {}}
        if self._session_cache:
            snapshot = self.page.evaluate("""() => ({
              url: location.href, text: document.body.innerText,
              activityID: window.activityID, customguid: window.customguid
            })""")
            parsed = urlparse(snapshot.get("url", ""))
            activity = self._session_cache["activity"]
            if (parsed.path.lower() == (ROOT + "HeartAdd").lower() and
                    parse_qs(parsed.query).get("acid") == [activity["id"]] and
                    str(snapshot.get("activityID", "")) == activity["id"]):
                account = _account_from_text(snapshot.get("text", ""))
                if not account:
                    raise BrowserValidationError("无法读取学校辅导员工号")
                if account != self._session_cache["account"]:
                    self._verified.clear()
                self._session_cache["account"] = account
                return copy.deepcopy(self._session_cache)
        return self._refresh_session()

    def _refresh_session(self):
        """Task boundary refresh; never used while a filled form is pending."""
        self._cancel()
        if self.page is None:
            raise BrowserValidationError("请先打开学校浏览器")
        if not self._logged_in():
            self._verified.clear()
            self._session_cache = None
            return {"authenticated": False, "account": "", "activity": {}}
        self._goto(ROOT + "Index")
        if not self._logged_in():
            self._verified.clear()
            self._session_cache = None
            return {"authenticated": False, "account": "", "activity": {}}
        self.page.wait_for_selector("a[onclick]:visible", timeout=15000)
        self.page.wait_for_function(r"""() => [...document.querySelectorAll('a[onclick]')].some(a =>
          a.getClientRects().length && /\binfo\(['"]\d+['"]\)/.test(a.getAttribute('onclick') || ''))""")
        cards = self.page.evaluate(r"""() => [...document.querySelectorAll('a[onclick]')].flatMap(a => {
          const match = (a.getAttribute('onclick') || '').match(/\binfo\(['"]([^'"]+)['"]\)/);
          if (!match || !/^\d+$/.test(match[1]) || !a.getClientRects().length || a.closest('#grid_card_template')) return [];
          let el = a;
          while (el.parentElement && !/\d{1,2}月\d{1,2}|20\d{2}[-/.]\d/.test(el.innerText)) {
            const parent = el.parentElement;
            const count = [...parent.querySelectorAll('a[onclick]')].filter(x => /\binfo\(/.test(x.getAttribute('onclick'))).length;
            if (count > 1) break;
            el = parent;
          }
          return [{id: match[1], text: el.innerText}];
        })""")
        activity = _activity_from_cards(cards)
        # Use the real info() handler: it performs the school's campus/permission
        # check before entering ApplyNext. Do not bypass it with a direct URL.
        self.page.locator('a[onclick="info(\'' + activity["id"] + '\')"]:visible').click()
        try:
            self.page.wait_for_url("**/ApplyNext?**", timeout=15000)
        except Exception as exc:
            if not self._logged_in():
                raise SessionExpired("进入活动时登录失效") from exc
            raise BrowserValidationError("活动校区/访问权限检查未通过，未进入 ApplyNext") from exc
        if parse_qs(urlparse(self.page.url).query).get("id") != [activity["id"]]:
            raise BrowserValidationError("学校进入的活动与已识别活动不一致")
        self._goto(ROOT + "HeartAdd?type=1&acid=" + activity["id"])
        if not self._logged_in():
            self._verified.clear()
            return {"authenticated": False, "account": "", "activity": {}}
        account = _account_from_text(self.page.locator("body").inner_text())
        if not account:
            raise BrowserValidationError("无法读取学校辅导员工号，不能建立可靠账号会话")
        self._session_cache = {"authenticated": True, "account": account, "activity": activity}
        return copy.deepcopy(self._session_cache)

    def _session(self, activity):
        info = self._refresh_session()
        if not info["authenticated"]:
            raise SessionExpired("请在浏览器完成学校统一认证后重试预检")
        if not info["account"]:
            raise BrowserValidationError("无法读取学校显示的辅导员工号，拒绝使用姓名或临时 GUID 作为账号")
        current = info["activity"]
        if not activity or str(activity.get("id")) != current["id"]:
            raise BrowserValidationError("活动已变化，请重新确认最新启用活动并预检，禁止静默跨期")
        for key in ("start_date", "end_date", "name"):
            if key in activity and activity[key] != current[key]:
                raise BrowserValidationError("活动信息已变化，请重新预检")
        return info

    @staticmethod
    def _validate_row(row, activity):
        ids, names = row.get("student_ids"), row.get("student_names")
        if not isinstance(ids, list) or not ids or not isinstance(names, list) or len(ids) != len(names):
            raise BrowserValidationError("必须提供逐一对应的完整学号和姓名")
        if any(not isinstance(s, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", s) for s in ids):
            raise BrowserValidationError("学号必须为完整字符串，不能留空或含检索通配符")
        if len(set(ids)) != len(ids) or any(not isinstance(n, str) or not n.strip() for n in names):
            raise BrowserValidationError("学生学号重复或姓名为空")
        try:
            day = date.fromisoformat(row["date"])
            if day.isoformat() != row["date"]:
                raise ValueError()
            if not (date.fromisoformat(activity["start_date"]) <= day <= date.fromisoformat(activity["end_date"])):
                raise ValueError("日期不在活动范围内")
            if not all(re.fullmatch(r"\d{2}:\d{2}", row[key]) for key in ("start_time", "end_time")):
                raise ValueError("时间必须为 HH:mm")
            start = datetime.strptime(row["start_time"], "%H:%M")
            end = datetime.strptime(row["end_time"], "%H:%M")
            if end <= start:
                raise ValueError("结束时间必须晚于开始时间，不能跨日")
        except (KeyError, TypeError, ValueError) as exc:
            raise BrowserValidationError("谈话日期或时间无效/超出已确认活动范围") from exc
        talk = str(row.get("talk_type", ""))
        talk = {"一对一": "1", "一对多": "2", "一对一谈话": "1", "一对多谈话": "2",
                "个别谈话": "1", "集体谈话": "2"}.get(talk, talk)
        if talk not in ("1", "2") or (talk == "1" and len(ids) != 1) or (talk == "2" and len(ids) < 2):
            raise BrowserValidationError("谈话类型必须明确为一对一/一对多，且与学生人数一致")
        topics = row.get("topic")
        if isinstance(topics, str):
            topics = [x.strip() for x in re.split(r"[,，、;；|]", topics) if x.strip()]
        if not isinstance(topics, list) or not topics or any(t not in TOPICS for t in topics):
            raise BrowserValidationError("谈话主题必须来自学校提供的六个主题")
        location = row.get("location", row.get("address"))
        if not isinstance(location, str) or not location.strip():
            raise BrowserValidationError("谈话地点不能为空")
        if not isinstance(row.get("content"), str) or not row["content"].strip():
            raise BrowserValidationError("谈话内容不能为空")
        image = Path(str(row.get("image", "")))
        if not image.is_absolute() or not image.is_file() or image.suffix.lower() not in (".png", ".jpg", ".jpeg", ".gif"):
            raise BrowserValidationError("必须提供真实 PNG/JPEG/GIF 图片的绝对路径")
        if not 0 < image.stat().st_size <= 10 * 1024 * 1024:
            raise BrowserValidationError("图片不能为空且不得超过 10MB")
        with image.open("rb") as stream:
            magic = stream.read(12)
        valid = ((image.suffix.lower() == ".png" and magic.startswith(b"\x89PNG\r\n\x1a\n")) or
                 (image.suffix.lower() in (".jpg", ".jpeg") and magic.startswith(b"\xff\xd8\xff")) or
                 (image.suffix.lower() == ".gif" and magic[:6] in (b"GIF87a", b"GIF89a")))
        if not valid:
            raise BrowserValidationError("图片实际格式与扩展名不符")
        digest = hashlib.sha256(image.read_bytes()).hexdigest()
        if row.get("image_sha256") and digest != row["image_sha256"]:
            raise BrowserValidationError("图片内容已改变，请重新预览和预检")
        return talk, list(dict.fromkeys(topics))

    def _search_student(self, student_id, name):
        self._cancel()
        result = self.page.evaluate("""async key => {
          const response = await fetch('/studentwork/instructorworkapply/selectstudentlist', {
            method:'POST', credentials:'same-origin',
            headers:{'Content-Type':'application/x-www-form-urlencoded; charset=UTF-8'},
            body:new URLSearchParams({key, page:'1', rows:'100', _search:'false'})});
          const text = await response.text();
          return {status:response.status, url:response.url, text};
        }""", student_id)
        if result["status"] in (401, 403) or re.search(r"login|cas/|signin", result["url"], re.I):
            raise SessionExpired("学生检索时登录失效或无权限")
        try:
            payload = json.loads(result["text"])
        except (ValueError, TypeError) as exc:
            raise SessionExpired("学生检索未返回学校 JSON，请重新登录") from exc
        data = payload.get("data") if isinstance(payload, dict) else None
        if result["status"] != 200 or not isinstance(data, list):
            raise BrowserValidationError("学校学生检索失败或没有访问权限")
        try:
            if int(payload.get("records", len(data))) > len(data) or len(data) >= 100:
                raise BrowserValidationError("学号检索返回多页结果，无法证明唯一，拒绝模糊选择")
        except (ValueError, TypeError) as exc:
            raise BrowserValidationError("学校学生检索分页信息不可靠") from exc
        exact = [s for s in data if str(s.get("studentid", "")) == student_id]
        if len(exact) != 1 or str(exact[0].get("name", "")).strip() != name.strip() or not exact[0].get("userid"):
            raise BrowserValidationError("学号/姓名不匹配、无权限或结果不唯一：" + student_id + " / " + name)
        return copy.deepcopy(exact[0])

    def preflight(self, rows, activity):
        self._cancel()
        self._verified.clear()
        info = self._session(activity)
        resolved, verified = [], {}
        for row in rows:
            self._cancel()
            self._validate_row(row, info["activity"])
            students = [self._search_student(sid, name) for sid, name in zip(row["student_ids"], row["student_names"])]
            item = copy.deepcopy(row)
            item["_ledger543"] = {"account": info["account"], "activity_id": info["activity"]["id"],
                                  "students": students, "image_sha256": hashlib.sha256(Path(row["image"]).read_bytes()).hexdigest()}
            verified[_fingerprint(item)] = copy.deepcopy(item["_ledger543"])
            resolved.append(item)
        self._verified = verified
        return resolved

    def _fill(self, row, students, talk, topics):
        self.page.locator("#HeartType").select_option(talk)
        if self.page.locator("#HeartType").input_value() != talk:
            raise BrowserValidationError("学校谈话类型控件未同步")
        selected = self.page.evaluate("""students => {
          if (typeof AddTableStudentTwoParent !== 'function' || typeof GetStudentAllArrayTwo !== 'function')
            throw Error('学校学生选择函数已变化');
          for (const student of students) AddTableStudentTwoParent(student);
          return GetStudentAllArrayTwo();
        }""", students)
        if isinstance(selected, str):
            selected = [s for s in re.split(r"[,;]", selected) if s]
        if not isinstance(selected, list) or sorted(map(str, selected)) != sorted(str(s["userid"]) for s in students):
            raise BrowserValidationError("学校表单实际选中的学生与预检不一致")
        if not self.page.locator("#studeltidListtwo").is_visible():
            raise BrowserValidationError("学校学生选择表未显示，谈话类型可见控件未同步")
        self.page.locator("#ID-laydate-demo").fill(row["date"])
        self.page.locator("#timeRange").fill(row["start_time"] + " - " + row["end_time"])
        self.page.locator("#Address").fill(row.get("location", row.get("address")))
        self.page.locator("#HeartContent").fill(row["content"])
        self.page.evaluate("""topics => {
          if (!window.ApartmentXmSel) throw Error('学校主题控件已变化');
          const options = ApartmentXmSel.getData();
          const values = topics.map(name => {
            const matches = options.filter(x => x.name === name);
            if (matches.length !== 1) throw Error('学校主题不存在或不唯一: '+name);
            return {name: matches[0].name, value: matches[0].value === undefined ? matches[0].name : matches[0].value};
          });
          ApartmentXmSel.setValue(values);
          if (JSON.stringify(ApartmentXmSel.getValue('name').slice().sort()) !== JSON.stringify(topics.slice().sort()))
            throw Error('学校主题控件选择不一致');
        }""", topics)
        serialized = self._sync_form_time(row)
        self.page.locator("#upload").set_input_files(str(Path(row["image"])))
        if not self.page.evaluate("""() => Array.isArray(window.imgFile) && imgFile.length === 1 && imgFile[0] instanceof File && imgFile[0].size > 0"""):
            raise BrowserValidationError("学校图片控件未接收真实图片文件")
        return serialized

    def _sync_form_time(self, row):
        # The school uses globals set by laydate's done callback. A text fill alone
        # does not update those values. Verify the school's actual serialized data.
        checked = self.page.evaluate("""row => {
          if (typeof ProgessFromData !== 'function' || !('startTime' in window) || !('endTime' in window))
            throw Error('学校时间/序列化函数已变化');
          window.startTime = row.date + ' ' + row.start_time + ':00';
          window.endTime = row.date + ' ' + row.end_time + ':00';
          const minutes = (Date.parse(window.endTime.replace(/-/g,'/')) - Date.parse(window.startTime.replace(/-/g,'/'))) / 60000;
          document.querySelector('#TimeStr').value = String(minutes) + '分钟';
          const result = ProgessFromData();
          return {result, start:window.startTime, end:window.endTime};
        }""", row)
        data = checked.get("result")
        if not isinstance(data, dict):
            raise BrowserValidationError("无法核对学校 ProgessFromData 结果，拒绝提交")
        self._verify_serialized(data, row)
        talk, topics = self._validate_row(row, {"start_date": row["date"], "end_date": row["date"]})
        selected = data.get("stuUserId")
        if isinstance(selected, str):
            selected = [s for s in re.split(r"[,;]", selected) if s]
        proof = self._verified.get(_fingerprint(row), {})
        expected = sorted(str(s["userid"]) for s in proof.get("students", []))
        actual = sorted(map(str, selected)) if isinstance(selected, list) else []
        serialized_topics = [s.strip() for s in re.split(r"[,，、;；|]", str(data.get("HeartTopicStr", ""))) if s.strip()]
        if str(data.get("HeartType")) != talk or not expected or actual != expected or sorted(serialized_topics) != sorted(topics):
            raise BrowserValidationError("学校序列化的学生/类型/主题与预检不一致")
        if not data.get("TimeStr"):
            raise BrowserValidationError("学校序列化的谈话时长为空")
        return data

    def _current_form_identity(self, proof, serialized):
        # Deliberately read only the current page. session_info() or _goto()
        # here would navigate away and destroy the filled form and File objects.
        snapshot = self.page.evaluate("""() => ({
          url: location.href, text: document.body.innerText,
          activityID: window.activityID, customguid: window.customguid
        })""")
        if _account_from_text(snapshot.get("text", "")) != proof["account"]:
            self._verified.clear()
            raise SessionExpired("填表后学校账号已变化或工号不可读取，未开始提交")
        parsed = urlparse(snapshot.get("url", ""))
        expected_id = str(proof["activity_id"])
        if (parsed.scheme != "https" or parsed.netloc.lower() != "me.swpu.edu.cn" or
                parsed.path.lower() != (ROOT + "HeartAdd").lower() or
                parse_qs(parsed.query).get("acid") != [expected_id] or
                str(snapshot.get("activityID", "")) != expected_id or
                str(serialized.get("activityID", "")) != expected_id):
            raise BrowserValidationError("填表后的页面活动/URL与预检不一致，未开始提交")
        guid = snapshot.get("customguid")
        if not isinstance(guid, str) or not guid.strip() or serialized.get("customguid") != guid:
            raise BrowserValidationError("学校表单唯一标识缺失或已变化，未开始提交")
        return {"activityID": expected_id, "customguid": guid,
                "StratTime": str(serialized["StratTime"]), "EndTime": str(serialized["EndTime"])}

    @staticmethod
    def _verify_serialized(data, row):
        lower = {str(k).lower(): v for k, v in data.items()}
        start = lower.get("strattime", lower.get("starttime"))
        end = lower.get("endtime")
        def same(value, expected):
            return str(value).replace("T", " ").removesuffix(":00") == expected
        if not same(start, row["date"] + " " + row["start_time"]) or not same(end, row["date"] + " " + row["end_time"]):
            raise BrowserValidationError("学校序列化的开始/结束时间与输入不一致")
        if str(data.get("HeartType")) not in ("1", "2") or not data.get("stuUserId"):
            raise BrowserValidationError("学校序列化的谈话类型或学生为空")
        if data.get("Address") != row.get("location", row.get("address")) or data.get("HeartContent") != row["content"]:
            raise BrowserValidationError("学校序列化的地点/内容与输入不一致")

    def submit(self, row, activity, on_commit):
        self._cancel()
        info = self._session(activity)
        fingerprint = _fingerprint(row)
        proof = self._verified.get(fingerprint)
        if not proof or row.get("_ledger543") != proof:
            raise BrowserValidationError("此行未在当前浏览器完成预检，或预检后内容已改变")
        if proof["account"] != info["account"]:
            self._verified.clear()
            raise SessionExpired("学校账号已变化，必须重新预检学生权限")
        if proof["activity_id"] != info["activity"]["id"]:
            raise BrowserValidationError("预检活动与本次提交活动不一致")
        talk, topics = self._validate_row(row, info["activity"])
        if hashlib.sha256(Path(row["image"]).read_bytes()).hexdigest() != proof["image_sha256"]:
            raise BrowserValidationError("图片在预检后发生变化，必须重新预检")
        try:
            serialized = self._fill(row, proof["students"], talk, topics)
            identity = self._current_form_identity(proof, serialized)
        except (BrowserValidationError, SessionExpired):
            raise
        except Exception as exc:
            raise BrowserValidationError("学校表单填写/核验失败，未开始提交：" + str(exc)) from exc
        self._cancel()
        if not callable(on_commit):
            raise BrowserValidationError("缺少持久写前标记回调")
        # Hook is narrowly limited to the documented final-submit confirmation.
        submit_button = self.page.locator('input[onclick*="btnSubmit"][value="提交"]')
        if not re.fullmatch(r"\s*btnSubmit\(\s*['\"]1['\"]\s*\)\s*;?\s*", submit_button.get_attribute("onclick") or ""):
            raise BrowserValidationError("学校正式提交按钮已变化，拒绝保存草稿或猜测操作")
        self.page.evaluate(r"""() => {
          if (!window.pageGlobal || typeof pageGlobal.confirm !== 'function') throw Error('学校确认控件已变化');
          window.__ledger543Confirm = pageGlobal.confirm;
          window.__ledger543Confirmed = false;
          pageGlobal.confirm = function(message, callback) {
            if (String(message).replace(/\s/g,'') === '提交之后不可编辑，是否提交？' && typeof callback === 'function') {
              window.__ledger543Confirmed = true;
              return callback();
            }
            return window.__ledger543Confirm.apply(this, arguments);
          };
        }""")
        try:
            on_commit()  # Must finish durably BEFORE clicking (image upload is a write too).
        except Exception:
            self._restore_confirm()
            raise
        self._in_commit = True
        self._verified.pop(fingerprint, None)  # No retry, including after a timeout.
        try:
            return self._submit_and_observe(row, identity)
        except (BrowserValidationError, SessionExpired, OutcomeUncertain):
            raise
        except Exception as exc:
            raise OutcomeUncertain("提交已开始，但未取得明确学校结果；禁止自动重试：" + str(exc)) from exc
        finally:
            self._in_commit = False
            self._restore_confirm()

    def _restore_confirm(self):
        try:
            self.page.evaluate("""() => { if (window.__ledger543Confirm) {
              pageGlobal.confirm = window.__ledger543Confirm; delete window.__ledger543Confirm;
            }}""")
        except Exception:
            pass

    @staticmethod
    def _request_fields(request):
        """Decode the actual POST, refusing missing/duplicate/conflicting keys."""
        try:
            fields = parse_qs(urlparse(request.url).query, keep_blank_values=True)
            body = request.post_data
            if body:
                content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
                if content_type == "application/json":
                    decoded = json.loads(body)
                    if not isinstance(decoded, dict):
                        return {}
                    values = {k: [str(v)] for k, v in decoded.items() if isinstance(v, (str, int, float)) and not isinstance(v, bool)}
                elif content_type == "application/x-www-form-urlencoded":
                    values = parse_qs(body, keep_blank_values=True)
                else:
                    return {}
                for key, value in values.items():
                    fields.setdefault(key, []).extend(value)
            return {key: value[0] for key, value in fields.items() if len(value) == 1}
        except Exception:
            return {}

    def _submit_and_observe(self, row, identity):
        observed = []
        def response_received(response):
            parsed = urlparse(response.url)
            endpoint = parsed.path.rsplit("/", 1)[-1].lower()
            request = response.request
            requested = urlparse(request.url)
            if (endpoint not in ("addcheckpost", "heartaddpost") or request.method != "POST" or
                    parsed.scheme != "https" or parsed.netloc.lower() != "me.swpu.edu.cn" or
                    parsed.path.lower() != (ROOT + endpoint).lower() or
                    requested.scheme != parsed.scheme or requested.netloc.lower() != parsed.netloc.lower() or
                    requested.path.lower() != parsed.path.lower()):
                return
            fields = self._request_fields(request)
            required = ("activityID", "StratTime", "EndTime")
            if any(fields.get(key) != identity[key] for key in required):
                return
            if endpoint == "heartaddpost" and (fields.get("customguid") != identity["customguid"] or fields.get("typefalge") != "1"):
                return
            try:
                payload = response.json()
            except Exception:
                payload = None
            observed.append((endpoint, response.status, payload))
        self.page.on("response", response_received)
        try:
            self.page.locator('input[onclick*="btnSubmit"][value="提交"]').click()
            # Playwright pumps network events during waits; do not use time.sleep.
            for _ in range(120):
                finals = [x for x in observed if x[0] == "heartaddpost"]
                if finals:
                    _, status, payload = finals[-1]
                    if self.page.evaluate("() => window.__ledger543Confirmed === true") is not True:
                        raise OutcomeUncertain("正式提交响应未经过预期确认，必须人工核对台账")
                    if status == 200 and isinstance(payload, dict) and payload.get("isok") is True:
                        return {"isok": True, "msg": str(payload.get("msg", "")),
                                "record_id": row.get("record_id"), "response": payload}
                    if status == 200 and isinstance(payload, dict) and payload.get("isok") is False:
                        return {"isok": False, "msg": "学校明确拒绝正式提交：" + str(payload.get("msg", "未知原因")),
                                "record_id": row.get("record_id"), "response": payload}
                    raise OutcomeUncertain("学校正式提交响应不明确，必须人工核对台账")
                checks = [x for x in observed if x[0] == "addcheckpost"]
                if checks and checks[-1][1] == 200 and isinstance(checks[-1][2], dict) and checks[-1][2].get("isok") is False:
                    return {"isok": False, "msg": "学校填报前置检查拒绝：" + str(checks[-1][2].get("msg", "")),
                            "record_id": row.get("record_id"), "response": checks[-1][2]}
                if not self._logged_in():
                    # Once marked, login loss does not prove no write occurred.
                    raise OutcomeUncertain("提交期间登录失效，须人工核对是否已写入")
                self.page.wait_for_timeout(250)
            raise OutcomeUncertain("未收到明确的 HeartAddPost 成功响应，禁止自动重试")
        finally:
            self.page.remove_listener("response", response_received)

    def close(self):
        self._thread()
        if self._in_commit:
            raise OutcomeUncertain("提交仍在进行，不能通过关闭浏览器取消；请等待学校结果")
        context, playwright = self.context, self._playwright
        self.context = self.page = self._playwright = None
        self._session_cache = None
        self._verified.clear()
        first_error = None
        for stage, resource, method in (("adapter.context.close", context, "close"),
                                         ("adapter.playwright.stop", playwright, "stop")):
            if resource is None:
                continue
            try:
                getattr(resource, method)()
            except Exception as exc:
                if type(exc).__name__ == "TargetClosedError":
                    continue  # Playwright明确报告已终止；close保持幂等。
                lifecycle_diagnostic(Path(self.profile_dir).parent, stage, exc)
                if first_error is None:
                    first_error = exc
        if first_error is not None:
            raise BrowserCleanupError("浏览器清理未确认完成，请先关闭遗留窗口再重开") from first_error
