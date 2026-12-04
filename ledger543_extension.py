"""标准库543检测与有界任务broker：认证绑定扩展，单次交付，不访问浏览器或学校。"""
from collections import deque
import datetime as dt
import hashlib
import io
import json
from pathlib import Path
import re
import secrets
import threading
import time
import zipfile
import base64
import copy

EXTENSION_ORIGIN = re.compile(r"chrome-extension://[a-p]{32}\Z")
TTL_SECONDS = 90
PAIR_SECONDS = 120
EXECUTION_VERSION = "1.1.0"
ERROR_CODES = frozenset(("TARGET_AMBIGUOUS", "TARGET_CHANGED", "ACCOUNT_UNREADABLE", "ACCOUNT_CHANGED", "ACTIVITY_CHANGED",
    "CONTROLS_CHANGED", "ROW_INVALID", "IMAGE_CHANGED", "SERIALIZATION_CHANGED", "FORM_CHANGED", "ACTIVITY_UNREADABLE",
    "ACTIVITY_AMBIGUOUS", "OP_NOT_ALLOWED", "SESSION_EXPIRED", "STUDENT_MISMATCH", "STUDENT_RESULTS_INCOMPLETE",
    "FORM_NOT_EMPTY", "BINDING_CHANGED", "PREFLIGHT_REQUIRED", "PREPARED_REQUIRED", "GUID_REUSED", "NAVIGATION_NOT_CONFIRMED",
    "SCHOOL_OPERATION_FAILED", "COMMAND_EXPIRED", "WORKER_RESTARTED", "RESULT_NOT_RESTORABLE", "RESULT_TOO_LARGE"))
TASK_OPS = frozenset(("connect", "session", "preflight_student", "prepare", "commit"))


def safe_extension_code(code):
    if isinstance(code, str) and code in ERROR_CODES | {"WRITE_OUTCOME_UNKNOWN"}:
        return code
    return "UNKNOWN_EXTENSION_ERROR"


def _validated_bind_diag(value):
    """可选诊断仅内存保存固定枚举/标量，任何非法值均丢弃，不影响心跳。"""
    try:
        if len(json.dumps(value, ensure_ascii=False).encode("utf-8")) > 2048:
            return None
        required = {"chosen", "flow", "last_step"}
        steps = ("ACT_GLOBAL_MISSING", "INDEX_NAV", "INFO_CLICK", "ADD_CLICK", "ADD_NOT_FOUND",
                 "ADD_AMBIGUOUS", "NEW_DOC_WAIT_FAILED", "CONTROLS_MISSING", "THEME_MISSING")
        if not isinstance(value, dict) or not required <= set(value) or set(value) - required - {"steps"}:
            return None
        chosen = value["chosen"]
        chosen_required = {"page_type", "usable", "visible", "missing_count"}
        chosen_optional = {"renderer", "init_fn", "init_threw"}
        if (not isinstance(chosen, dict) or not chosen_required <= set(chosen)
                or set(chosen) - chosen_required - chosen_optional
                or any(type(chosen[key]) is not bool for key in chosen_optional if key in chosen)
                or not isinstance(chosen["page_type"], str)
                or chosen["page_type"] not in ("HeartAdd", "HeartList", "ApplyNext", "Index", "other")
                or type(chosen["usable"]) is not bool or type(chosen["visible"]) is not bool
                or type(chosen["missing_count"]) is not int or not 0 <= chosen["missing_count"] <= 100
                or not isinstance(value["flow"], str) or value["flow"] not in ("direct", "index")
                or not isinstance(value["last_step"], str) or value["last_step"] not in steps):
            return None
        if "steps" in value and (not isinstance(value["steps"], list) or len(value["steps"]) > 9
                                 or any(not isinstance(step, str) or step not in steps for step in value["steps"])):
            return None
        return copy.deepcopy(value)
    except (TypeError, ValueError, OverflowError, RecursionError):
        return None


STATIC_FILES = frozenset(("manifest.json", "background.js", "popup.html", "popup.js", "popup.css", "content.js", "executor.js", "README.md"))


class BrokerError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def _iso(timestamp):
    return dt.datetime.fromtimestamp(timestamp, dt.timezone.utc).isoformat()


def static_extension_files(directory):
    """白名单内静态源码；不递归收集任意文件、测试、配置、凭据或符号链接。"""
    root = Path(directory)
    if not root.is_dir() or root.is_symlink():
        raise BrokerError("检测扩展文件尚未准备好，请更新完整源码或安装包", 503)
    files = []
    for name in sorted(STATIC_FILES):
        path = root / name
        if path.is_file() and not path.is_symlink():
            files.append((name, path))
    icons = root / "icons"
    if icons.is_dir() and not icons.is_symlink():
        for path in sorted(icons.iterdir()):
            if path.is_file() and not path.is_symlink() and path.suffix.lower() in (".png", ".svg"):
                files.append(("icons/" + path.name, path))
    names = {name for name, _ in files}
    if not {"manifest.json", "background.js", "popup.html", "popup.js"}.issubset(names):
        raise BrokerError("检测扩展文件不完整，请等待完整扩展源码或更新安装包", 503)
    if len(files) > 100 or sum(path.stat().st_size for _, path in files) > 5 * 1024 * 1024:
        raise BrokerError("检测扩展静态文件超限，请检查安装包", 503)
    return files


def extension_archive(directory=None):
    if directory is None:
        from app_paths import res
        directory = res("extensions/ledger543-detector")
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, path in static_extension_files(directory):
            archive.writestr("ledger543-detector/" + name, path.read_bytes())
    return output.getvalue()


class DetectionBroker:
    def __init__(self, directory, clock=time.time):
        self.directory = Path(directory)
        self.clock = clock
        self.lock = threading.RLock()
        self.token_hash = None
        self.origin = None
        self.code = None
        self.code_expires = 0
        self.attempts = 0
        self.failures = deque()
        self.heartbeat = None
        self.condition = threading.Condition(self.lock)
        self.client_instance = None
        self.active_job = None
        self.pending = None
        self.acks = {}
        self.last_poll = None
        try:
            stored = json.loads((self.directory / "auth.json").read_text(encoding="utf-8"))
            if (stored.get("version") == 1 and re.fullmatch(r"[a-f0-9]{64}", stored.get("token_hash", ""))
                    and EXTENSION_ORIGIN.fullmatch(stored.get("origin", ""))):
                self.token_hash, self.origin = stored["token_hash"], stored["origin"]
                self.client_instance = stored.get("client_instance")
        except (OSError, ValueError, TypeError, AttributeError):
            pass  # 未配对/损坏的本地认证记录不能使检测变成成功。

    def create_pair_code(self):
        with self.lock:
            self.code = "%08d" % secrets.randbelow(100000000)
            self.code_expires = self.clock() + PAIR_SECONDS
            self.attempts = 0
            # 只生成新code不撤有效token，旧扩展仍可报告，成功换绑后才撤旧token。
            return {"ok": True, "pair_code": self.code, "expires_at": _iso(self.code_expires),
                    "expires_in": PAIR_SECONDS, "extension_download_url": "/api/ledger543/extension/download"}

    @staticmethod
    def _origin(origin):
        if not isinstance(origin, str) or not EXTENSION_ORIGIN.fullmatch(origin):
            raise BrokerError("仅接受合法的检测扩展Origin", 403)

    def pair(self, obj, origin):
        self._origin(origin)
        with self.lock:
            if self.active_job is not None:
                raise BrokerError("自动填报连接仍在使用，请先断开连接后再重新配对", 409)
            now = self.clock()
            while self.failures and now - self.failures[0] >= 60:
                self.failures.popleft()
            self.attempts += 1
            if self.attempts > 10:
                self.code = None
            if len(self.failures) >= 5:
                if self.attempts >= 10:
                    self.code = None
                raise BrokerError("配对失败次数过多，请60秒后重新生成配对码", 429)
            valid = (isinstance(obj, dict) and set(obj) == {"protocol", "pair_code"}
                     and type(obj.get("protocol")) is int and obj["protocol"] == 1
                     and isinstance(obj.get("pair_code"), str) and re.fullmatch(r"[0-9]{8}", obj["pair_code"])
                     and self.code is not None and now < self.code_expires
                     and secrets.compare_digest(obj["pair_code"], self.code))
            if not valid:
                self.failures.append(now)
                if self.attempts >= 10:
                    self.code = None
                raise BrokerError("配对码无效、已使用或已过期，请重新生成", 400)
            token = secrets.token_urlsafe(32)
            token_hash = hashlib.sha256(token.encode("ascii")).hexdigest()
            from ledger543 import atomic_write
            try:
                atomic_write(self.directory / "auth.json", json.dumps({"version": 1, "token_hash": token_hash,
                            "origin": origin}, separators=(",", ":")).encode("utf-8"))
            except OSError:
                raise BrokerError("无法安全保存扩展认证，请检查本地数据目录权限", 503) from None
            self.token_hash, self.origin = token_hash, origin
            self.code = None
            self.heartbeat = None
            self.client_instance = None
            return {"ok": True, "protocol": 1, "token": token, "heartbeat_seconds": 30, "ttl_seconds": TTL_SECONDS}

    def receive_heartbeat(self, obj, origin, authorization):
        self._origin(origin)
        with self.lock:
            match = re.fullmatch(r"Bearer ([A-Za-z0-9_-]{43})", authorization or "")
            if (not match or not self.token_hash or self.origin != origin
                    or not secrets.compare_digest(hashlib.sha256(match[1].encode("ascii")).hexdigest(), self.token_hash)):
                raise BrokerError("扩展认证无效，请重新配对", 401)
            if isinstance(obj, dict) and type(obj.get("protocol")) is int and obj["protocol"] != 1:
                self.heartbeat = None  # 认证客户端切换到未知协议，不沿用旧版“未检测到”。
                raise BrokerError("检测协议版本不兼容，请使用匹配的扩展版本")
            required = {"protocol", "extension_version", "scan_complete", "matched_count"}
            if (not isinstance(obj, dict) or not required <= set(obj) or set(obj) - required - {"bind_diag"}
                    or type(obj.get("protocol")) is not int or obj["protocol"] != 1
                    or not isinstance(obj.get("extension_version"), str)
                    or not re.fullmatch(r"[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}", obj["extension_version"])
                    or type(obj.get("scan_complete")) is not bool
                    or type(obj.get("matched_count")) is not int or not 0 <= obj["matched_count"] <= 10000):
                raise BrokerError("检测报告格式无效；仅接受协议、扩展版本、完整扫描标记和匹配数量")
            previous_diag = self.heartbeat.get("bind_diag") if self.heartbeat else None
            diagnostic = _validated_bind_diag(obj.get("bind_diag"))
            self.heartbeat = {"at": self.clock(), "scan_complete": obj["scan_complete"], "match_count": obj["matched_count"],
                              "compatible": obj["extension_version"] == EXECUTION_VERSION, "version": obj["extension_version"]}
            if diagnostic is not None:
                self.heartbeat["bind_diag"] = diagnostic
            elif obj.get("bind_diag") is not None and previous_diag is not None:
                self.heartbeat["bind_diag"] = previous_diag  # 非法新值丢弃，保留最近合法值；缺省/null清除。
            return {"ok": True, "protocol": 1}

    def snapshot(self):
        with self.lock:
            snapshot = {"source": "extension", "connection": "unpaired", "result": "unknown",
                        "message": "请安装检测扩展并配对；尚未收到认证扩展扫描，不能判断页面是否已打开",
                        "checked_at": None, "age_seconds": None, "match_count": None, "scan_complete": False}
            if not self.token_hash:
                return snapshot
            snapshot.update(connection="waiting", message="扩展已配对，等待认证扫描报告；检测按钮只读取最近结果，不会打开或刷新页面")
            if self.heartbeat is None:
                return snapshot
            report = self.heartbeat
            if report.get("bind_diag") is not None:
                snapshot["bind_diag"] = copy.deepcopy(report["bind_diag"])
            age = max(0, self.clock() - report["at"])
            snapshot.update(connection="connected", checked_at=_iso(report["at"]), age_seconds=round(age, 3),
                            match_count=report["match_count"], scan_complete=report["scan_complete"])
            if age >= TTL_SECONDS:
                snapshot.update(connection="stale", message="扩展报告已超过90秒，当前页面状态未知；请检查扩展是否运行")
            elif not report["compatible"]:
                snapshot.update(message="检测扩展版本与当前工作台不兼容，页面状态未知；请更新匹配版本后重新检测")
            elif not report["scan_complete"]:
                snapshot.update(message="扩展未完成完整扫描，当前页面状态未知；不能据此判断未打开")
            elif report["match_count"]:
                snapshot.update(result="detected", message="最近一次完整扩展扫描检测到已打开的543页面；不代表已登录、已填表或已提交")
            else:
                snapshot.update(result="not_detected", message="最近一次完整扩展扫描未检测到543页面；仅为最近结果，不会打开页面")
            return snapshot

    def _authenticate(self, origin, authorization):
        self._origin(origin)
        match = re.fullmatch(r"Bearer ([A-Za-z0-9_-]{43})", authorization or "")
        if (not match or not self.token_hash or origin != self.origin or
                not secrets.compare_digest(hashlib.sha256(match[1].encode()).hexdigest(), self.token_hash)):
            raise BrokerError("扩展认证无效，请重新配对", 401)

    def _task_client(self, obj, origin, authorization, fields):
        self._authenticate(origin, authorization)
        if (not isinstance(obj, dict) or set(obj) != set(fields) | {"protocol", "client_instance"}
                or type(obj.get("protocol")) is not int or obj["protocol"] != 1
                or not isinstance(obj.get("client_instance"), str)
                or not re.fullmatch(r"[A-Za-z0-9_-]{16,128}", obj["client_instance"])):
            raise BrokerError("扩展任务协议或实例标识无效")
        if not self.heartbeat or not self.heartbeat.get("compatible") or self.clock() - self.heartbeat["at"] >= TTL_SECONDS:
            raise BrokerError("请更新并重载1.1.0扩展，等待新鲜心跳后连接自动填报", 409)
        if self.client_instance and self.client_instance != obj["client_instance"]:
            raise BrokerError("当前认证已绑定另一扩展实例，请断开后重新配对", 409)
        if not self.client_instance:
            from ledger543 import atomic_write
            atomic_write(self.directory / "auth.json", json.dumps({"version":1, "token_hash":self.token_hash,
                         "origin":self.origin, "client_instance":obj["client_instance"]}).encode())
            self.client_instance = obj["client_instance"]

    @staticmethod
    def validate_target(target):
        if target is None:
            return
        if (not isinstance(target, dict) or set(target) != {"tab_id", "frame_id", "document_id"}
                or type(target["tab_id"]) is not int or target["tab_id"] < 0
                or type(target["frame_id"]) is not int or target["frame_id"] < 0
                or not isinstance(target["document_id"], str) or not 1 <= len(target["document_id"]) <= 128):
            raise BrokerError("目标页面标识无效")

    def task_connect(self, obj, origin, authorization):
        with self.lock:
            self._task_client(obj, origin, authorization, {"target"})
            self.validate_target(obj["target"])
            self.last_poll = self.clock()
            return copy.deepcopy(obj["target"])

    def credential_stamp(self):
        with self.lock:
            return (self.token_hash, self.origin, self.client_instance)

    def begin_job(self, expected_credential=None):
        with self.lock:
            if expected_credential is not None and expected_credential != self.credential_stamp():
                raise BrokerError("扩展认证代次在连接前已变化，请重新连接", 409)
            if self.active_job:
                raise BrokerError("已有自动填报连接，请先断开旧连接", 409)
            if not self.client_instance or not self.heartbeat or not self.heartbeat.get("compatible"):
                raise BrokerError("请使用1.1.0扩展配对并启动任务轮询后再连接", 409)
            if self.clock() - self.heartbeat["at"] >= TTL_SECONDS:
                raise BrokerError("扩展心跳已过期，请重载扩展后再试", 409)
            self.active_job = secrets.token_urlsafe(24)
            return self.active_job

    def job_alive(self, job_id):
        with self.lock:
            return (self.active_job == job_id and self.last_poll is not None and
                    self.clock() - self.last_poll < TTL_SECONDS and self.heartbeat is not None and
                    self.heartbeat.get("compatible") and self.clock() - self.heartbeat["at"] < TTL_SECONDS)

    def end_job(self, job_id):
        with self.condition:
            if self.active_job == job_id:
                self.active_job = None
                self.pending = None
                self.condition.notify_all()

    def _persist_command(self, command, phase, result=None):
        from ledger543 import atomic_write
        binding = command.get("binding") or {}
        summary = {"job_id":command["job_id"], "command_id":command["command_id"], "nonce":command["nonce"],
                   "op":command["op"], "phase":phase, "expires_at":command["expires_at"],
                   "connection_id":binding.get("connection_id"), "tab_id":binding.get("tab_id"),
                   "frame_id":binding.get("frame_id"), "document_id":binding.get("document_id"),
                   "account_sha256":hashlib.sha256(str(binding.get("account", "")).encode()).hexdigest(),
                   "activity_id":(binding.get("activity") or {}).get("id")}
        if isinstance(result, dict):
            kind = result.get("kind")
            if kind in ("connected", "session", "student", "prepared", "committed", "error", "uncertain", "rejected"):
                summary["result_kind"] = kind
                data = result.get("data")
                if kind in ("error", "uncertain"):
                    summary["safe_code"] = safe_extension_code(data.get("code") if isinstance(data, dict) else None)
                elif kind == "rejected" and isinstance(data, dict) and data.get("stage") in ("add_check", "upload", "final"):
                    summary["result_stage"] = data["stage"]
        # 不保存谈话内容、学生、图片、token或明文账号；启动时绝不加载为待重发命令。
        atomic_write(self.directory / "last-command.json", json.dumps(summary, separators=(",", ":")).encode())

    def request(self, job_id, op, payload, binding=None, asset=None, cancel_event=None, timeout: float = 120):
        if op not in ("connect", "session", "preflight_student", "prepare", "commit"):
            raise BrokerError("不支持的扩展任务操作")
        with self.condition:
            if (self.active_job != job_id or self.pending is not None
                    or (op != "connect" and not self.job_alive(job_id))):
                raise BrokerError("自动填报连接已失效或任务仍在进行", 409)
            now = self.clock()
            command = {"job_id":job_id, "command_id":secrets.token_urlsafe(24), "nonce":secrets.token_urlsafe(32),
                       "op":op, "payload":copy.deepcopy(payload), "binding":copy.deepcopy(binding), "expires_at":_iso(now + timeout)}
            if len(json.dumps(command, ensure_ascii=False).encode()) > 64 * 1024:
                raise BrokerError("学校记录命令超过64KiB，请减少单条学生数或拆分内容")
            self._persist_command(command, "published")
            pending = {"command":command, "deadline":now + timeout, "delivered":False, "result":None, "asset":asset}
            self.pending = pending
            deadline = time.monotonic() + timeout
            try:
                while pending["result"] is None:
                    if self.active_job != job_id or self.clock() >= pending["deadline"] or time.monotonic() >= deadline:
                        raise BrokerError("扩展任务租约已过期或连接已中断；禁止自动重发", 409)
                    if cancel_event is not None and cancel_event.is_set() and op != "commit":
                        raise BrokerError("扩展任务已在写入前取消", 409)
                    self.condition.wait(.1)  # Condition释放broker锁，HTTP能poll/ack/asset。
                return copy.deepcopy(pending["result"])
            finally:
                if self.pending is pending:
                    self.pending = None

    def task_poll(self, obj, origin, authorization):
        with self.condition:
            self._task_client(obj, origin, authorization, set())
            self.last_poll = self.clock()
            command = None
            if self.pending and self.pending["result"] is None and self.clock() < self.pending["deadline"] and not self.pending["delivered"]:
                self._persist_command(self.pending["command"], "delivered")
                self.pending["delivered"] = True  # 先落盘，再单次交付。即使响应丢失也不重放。
                command = copy.deepcopy(self.pending["command"])
            return {"ok":True, "poll_after_ms":1000, "command":command}

    def _command_identity(self, obj):
        return tuple(obj.get(k) for k in ("job_id", "command_id", "nonce"))

    def task_ack(self, obj, origin, authorization):
        with self.condition:
            self._task_client(obj, origin, authorization, {"job_id", "command_id", "nonce", "result"})
            key = self._command_identity(obj)
            if any(not isinstance(v, str) or not 1 <= len(v) <= 128 for v in key):
                raise BrokerError("任务回执标识无效")
            result = obj["result"]
            if (not isinstance(result, dict) or set(result) != {"ok", "kind", "data"}
                    or type(result["ok"]) is not bool or not isinstance(result["kind"], str)
                    or not isinstance(result["data"], dict)):
                raise BrokerError("任务回执结构无效")
            hashed = hashlib.sha256(json.dumps(result, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()
            if key in self.acks:
                if self.acks[key] != hashed:
                    raise BrokerError("同一命令收到冲突回执", 409)
                return {"ok":True, "accepted":True}
            pending = self.pending
            if (not pending or not pending["delivered"] or self._command_identity(pending["command"]) != key
                    or self.active_job != key[0] or self.clock() >= pending["deadline"]):
                raise BrokerError("任务回执不匹配、未交付或已过期", 409)
            expected = {"connect":"connected", "session":"session", "preflight_student":"student", "prepare":"prepared", "commit":"committed"}[pending["command"]["op"]]
            if (result["ok"] and result["kind"] != expected) or (not result["ok"] and result["kind"] not in ("error", "uncertain", "rejected")):
                raise BrokerError("任务回执类型不匹配", 409)
            if result["kind"] in ("error", "uncertain"):
                allowed = ERROR_CODES if result["kind"] == "error" else {"WRITE_OUTCOME_UNKNOWN"}
                if (set(result["data"]) != {"code"} or not isinstance(result["data"].get("code"), str)
                        or result["data"]["code"] not in allowed):
                    # 拒绝仍不推进ACK/租约；只留白名单化的诊断，不保存恶意code或data原体。
                    self._persist_command(pending["command"], "delivered", result=result)
                    raise BrokerError("任务错误码不在固定安全协议中", 409)
            if result["kind"] == "student" and len(json.dumps(result["data"].get("student", {}), ensure_ascii=False).encode()) > 16384:
                raise BrokerError("学生证明超过16KiB")
            self._persist_command(pending["command"], "acknowledged", result=result)
            self.acks[key] = hashed
            if len(self.acks) > 2048:
                self.acks.pop(next(iter(self.acks)))
            pending["result"] = copy.deepcopy(result)
            pending["asset"] = None
            self.condition.notify_all()
            return {"ok":True, "accepted":True}

    def task_asset(self, obj, origin, authorization):
        with self.lock:
            self._task_client(obj, origin, authorization, {"job_id", "command_id", "nonce", "asset_id"})
            pending = self.pending
            if (not pending or pending["command"]["op"] != "prepare" or not pending["delivered"]
                    or self.clock() >= pending["deadline"] or pending["result"] is not None
                    or self._command_identity(obj) != self._command_identity(pending["command"])):
                raise BrokerError("图片资产不属于当前有效准备任务", 409)
            asset = pending["asset"]
            if not asset or obj["asset_id"] != asset["asset_id"]:
                raise BrokerError("图片资产标识不匹配", 403)
            raw = asset["read"]()
            if len(raw) > 10 * 1024 * 1024 or hashlib.sha256(raw).hexdigest() != asset["sha256"]:
                raise BrokerError("图片已变化或超限，请重新预检", 409)
            return {"ok":True, **{k:asset[k] for k in ("asset_id", "filename", "mime", "size", "sha256")},
                    "base64":base64.b64encode(raw).decode("ascii")}
