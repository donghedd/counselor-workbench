# -*- coding: utf-8 -*-
"""辅导员工作台 · 双击启动入口（由 PyInstaller 打包为 辅导员工作台.exe）

双击后不再打开浏览器，而是弹出一个独立窗口（和普通桌面软件一样）：
1. 自动定位 exe 所在目录（数据目录），不需要用户配置任何路径；
2. 若 dashboard.html 缺失，先自动生成一次；
3. 在后台启动仅监听 127.0.0.1 的本地服务，并把工作台装进一个原生窗口；
4. 关闭窗口 = 停止服务，不联网、不上传任何数据。

窗口外壳优先级：WebView2（pywebview）→ Edge --app 独立窗口 → 默认浏览器（兜底）。
"""
import os
import re
import sys
import time
import base64
import traceback

from app_paths import APP_HOME

APP_TITLE = "辅导员工作台"
LOG_PATH = os.path.join(APP_HOME, "启动日志.txt")
DASH = os.path.join(APP_HOME, "dashboard.html")
_QUITTING = False       # 正常关窗退出时置位，告诉看门狗别再管


# ---------------------------------------------------------------- 基础工具
def _log(msg):
    """窗口模式下没有控制台，写文件方便排查。"""
    try:
        with open(LOG_PATH, "a", encoding="utf-8") as f:
            f.write("[%s] %s\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), msg))
    except Exception:
        pass
    try:
        if sys.stdout is not None:
            print(msg)
    except Exception:
        pass


def _fix_streams():
    """--noconsole 打包后 sys.stdout 为 None，避免 print 报错。"""
    for name in ("stdout", "stderr"):
        if getattr(sys, name, None) is None:
            try:
                setattr(sys, name, open(LOG_PATH, "a", encoding="utf-8", buffering=1))
            except Exception:
                pass
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


def _dpi_aware():
    """避免高分屏下窗口发虚。"""
    if os.name != "nt":
        return
    try:
        import ctypes
        ctypes.windll.shcore.SetProcessDpiAwareness(1)
    except Exception:
        try:
            ctypes.windll.user32.SetProcessDPIAware()
        except Exception:
            pass


def _icon_path():
    from app_paths import res
    p = res("app.ico", os.path.join("installer", "assets", "app.ico"))
    return p if os.path.exists(p) else None


def _find_hwnd(title, timeout=8.0):
    """按标题找窗口句柄（窗口刚创建时可能还没出来，轮询一会）。"""
    if os.name != "nt":
        return 0
    import ctypes
    u = ctypes.windll.user32
    end = time.time() + timeout
    while time.time() < end:
        h = u.FindWindowW(None, title)
        if h:
            return h
        time.sleep(0.2)
    return 0


def _apply_icon():
    """把窗口图标换成工作台自己的图标（标题栏左上角 + 任务栏）。"""
    _start_window_guard()       # 无论有没有图标都要看守窗口存活
    ico = _icon_path()
    if os.name != "nt" or not ico:
        return
    try:
        import ctypes
        u = ctypes.windll.user32
        h = _find_hwnd(APP_TITLE)
        if not h:
            return
        IMAGE_ICON, LR_LOADFROMFILE = 1, 0x10
        WM_SETICON, ICON_SMALL, ICON_BIG = 0x0080, 0, 1
        for size, which in ((16, ICON_SMALL), (32, ICON_BIG)):
            hicon = u.LoadImageW(None, ico, IMAGE_ICON, size, size, LR_LOADFROMFILE)
            if hicon:
                u.SendMessageW(h, WM_SETICON, which, hicon)
    except Exception:
        _log("设置窗口图标失败：\n" + traceback.format_exc())
    _start_window_guard()


def _stop_window_guard_flag():
    global _QUITTING
    _QUITTING = True


def _start_window_guard():
    """看门狗：窗口被销毁但 WebView 没退干净时，自己退出。

    没有这一层会出现「进程还在、端口被占、屏幕上什么窗口都没有」的僵尸状态，
    用户再双击图标只会撞上它——表现就是「打不开了」。
    """
    def loop():
        time.sleep(6)               # 给窗口创建/设置标题留时间
        miss = 0
        while not _QUITTING:
            time.sleep(2.5)
            if _QUITTING:
                return
            try:
                if _find_hwnd(APP_TITLE, timeout=0.3):
                    miss = 0
                    continue
            except Exception:
                continue
            miss += 1
            if miss >= 2:
                _log("窗口已不存在，退出进程（避免占用端口变成僵尸）。")
                os._exit(0)

    try:
        import threading
        threading.Thread(target=loop, daemon=True).start()
    except Exception:
        pass


# ---------------------------------------------------------------- 准备数据
def _prepare():
    try:
        os.chdir(APP_HOME)
    except Exception:
        pass

    data_dir = os.path.join(APP_HOME, "data")
    if not os.path.isdir(data_dir):
        # 全新机器首次运行：用 data_template 的空表结构自动初始化
        try:
            import init_data
            init_data.ensure_data()
        except Exception:
            _log("初始化数据目录失败：\n" + traceback.format_exc())
    if not os.path.isdir(data_dir):
        return False

    try:
        from server import dashboard_needs_rebuild
        if dashboard_needs_rebuild(APP_HOME):
            _log("首次运行或模板更新，正在生成看板…")
            import build
            build.main()
    except Exception:
        _log("看板生成失败：\n" + traceback.format_exc())
        return False
    return True


# ---------------------------------------------------------------- 三种窗口外壳
def _downloads_dir():
    """定位系统的「下载」文件夹（中文系统可能叫 Downloads）。"""
    if os.name == "nt":
        try:
            import winreg
            key = r"Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders"
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key) as k:
                p = winreg.QueryValueEx(k, "{374DE290-123F-4565-9164-39C4925E467B}")[0]
            if p and os.path.isdir(p):
                return p
        except Exception:
            pass
    home = os.path.expanduser("~")
    for cand in (os.path.join(home, "Downloads"), os.path.join(home, "下载")):
        if os.path.isdir(cand):
            return cand
    return home


def _safe_name(name):
    """去掉路径成分和非法字符，只留文件名。"""
    name = os.path.basename(str(name or "").replace("\\", "/"))
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(" .")
    return name or "导出文件"


class _JsApi:
    """给页面提供的少量本地能力（WebView2 默认禁止浏览器下载，这里弹另存为后落盘）。"""

    def save_as_capable(self):
        """供前端识别「本程序的保存接口会先让用户选地址」；旧版 exe 没有这个方法。"""
        return True

    def choose_directory(self):
        """只返回用户明确选择的目录；取消/不可用返回空字符串。"""
        try:
            import webview
            if not webview.windows:
                return ""
            folder_type = webview.FileDialog.FOLDER if hasattr(webview, "FileDialog") else webview.FOLDER_DIALOG
            selected = webview.windows[0].create_file_dialog(folder_type, directory="", allow_multiple=False)
            return str(selected[0]) if selected else ""
        except Exception:
            return ""

    def save_bytes(self, filename, b64):
        """所有下载都先弹「另存为」让用户选保存地址；取消就返回 cancelled，不落盘。"""
        name = _safe_name(filename)
        try:
            data = base64.b64decode(b64 or "")
        except Exception:
            return {"ok": False, "msg": "数据解码失败"}
        _, ext = os.path.splitext(name)
        low = ext.lower()
        if low == ".csv":
            types = ("CSV 文件 (*.csv)",)
        elif low in (".xlsx", ".xlsm"):
            types = ("Excel 文件 (*.xlsx;*.xlsm)",)
        else:
            types = ()
        try:
            import webview
            if not webview.windows:
                return {"ok": False, "msg": "无法打开保存窗口"}
            dlg = webview.FileDialog.SAVE if hasattr(webview, "FileDialog") else webview.SAVE_DIALOG
            selected = webview.windows[0].create_file_dialog(
                dlg, directory=_downloads_dir(), save_filename=name, file_types=types)
            if not selected:               # 用户在「另存为」里点了取消
                return {"ok": False, "cancelled": True}
            path = str(selected[0])
            if ext and not os.path.splitext(path)[1]:
                path += ext                 # 只改了名字、没写扩展名时补上
        except Exception as e:
            _log("选择保存位置失败：%s" % e)
            return {"ok": False, "msg": "选择保存位置失败：%s" % e}
        try:
            with open(path, "wb") as f:
                f.write(data)
        except Exception as e:
            _log("保存文件失败：%s" % e)
            return {"ok": False, "msg": "写入失败：%s" % e}
        _log("已保存：%s" % path)
        return {"ok": True, "path": path, "dir": os.path.dirname(path),
                "name": os.path.basename(path), "size": len(data)}

    def open_folder(self, path):
        """打开文件所在文件夹（页面保存成功后提示用）。"""
        try:
            folder = path if os.path.isdir(path) else os.path.dirname(path)
            if folder and os.path.isdir(folder):
                if os.name == "nt":
                    os.startfile(folder)
                return {"ok": True}
        except Exception as e:
            _log("打开文件夹失败：%s" % e)
        return {"ok": False}


def _run_webview(url):
    """首选：WebView2 原生窗口（无地址栏、无标签页，关窗即退出）。"""
    import webview
    try:
        webview.settings["ALLOW_DOWNLOADS"] = True   # 允许页面直接触发的下载
    except Exception:
        pass
    webview.create_window(
        APP_TITLE, url,
        width=1366, height=880, min_size=(1080, 700),
        background_color="#f2f5fa", text_select=True,
        js_api=_JsApi(),
    )
    webview.start(_apply_icon)


def _edge_exe():
    for p in (r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
              r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"):
        if os.path.exists(p):
            return p
    return None


def _run_edge_app(url):
    """次选：用 Edge 的应用窗口模式，视觉上同样没有浏览器界面。"""
    exe = _edge_exe()
    if not exe:
        return False
    import subprocess
    profile = os.path.join(APP_HOME, "webview-profile")
    p = subprocess.Popen([
        exe, "--app=" + url,
        "--user-data-dir=" + profile,
        "--no-first-run", "--no-default-browser-check",
        "--window-size=1366,880",
    ])
    _find_hwnd("辅导员多工作域工作台", timeout=20)
    p.wait()
    return True


def _run_browser(url):
    """兜底：老办法，用默认浏览器打开，并保持服务运行。"""
    import threading
    try:
        import webbrowser
        webbrowser.open(url)
    except Exception:
        pass
    threading.Event().wait()


# ---------------------------------------------------------------- 入口
def _start_url(port):
    """启动页。

    默认先打开 boot.html：它会顺手检查一次更新，发现新版本就下载、静默安装、
    装完自动重启到新版；没有更新就立刻跳进首页，用户基本感觉不到中间这一步。
    自动更新关掉（或没有 boot.html，比如老版本残留目录）时直接进看板。
    """
    try:
        import updater
        if updater.auto_enabled() and os.path.exists(os.path.join(APP_HOME, "boot.html")):
            return "http://127.0.0.1:%d/boot.html" % port
    except Exception:
        _log("自动更新检查不可用，直接进入看板：\n" + traceback.format_exc())
    return "http://127.0.0.1:%d/dashboard.html" % port


def _ensure_on_screen(h):
    """窗口跑到屏幕外（换过显示器、改过分辨率）时挪回可见区域，否则用户会以为没打开。"""
    try:
        import ctypes
        u = ctypes.windll.user32
        class RECT(ctypes.Structure):
            _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long),
                        ("right", ctypes.c_long), ("bottom", ctypes.c_long)]
        r = RECT()
        if not u.GetWindowRect(h, ctypes.byref(r)):
            return
        w, ht = r.right - r.left, r.bottom - r.top
        if w <= 100 or ht <= 100:
            return
        sw, sh = u.GetSystemMetrics(0), u.GetSystemMetrics(1)
        # 标题栏够得着就算在屏幕内（留给用户自己拖）
        if 0 <= r.left < sw - 120 and 0 <= r.top < sh - 80:
            return
        x, y = max(0, (sw - w) // 2), max(0, (sh - ht) // 2)
        u.SetWindowPos(h, 0, x, y, w, ht, 0x0004 | 0x0010)  # NOZORDER | NOACTIVATE
    except Exception:
        pass


def _pid_on_port(port):
    """谁在监听这个端口（用 netstat 解析，不额外依赖 psutil）。"""
    if os.name != "nt":
        return 0
    import subprocess
    try:
        out = subprocess.check_output(["netstat", "-ano", "-p", "TCP"],
                                      creationflags=0x08000000,
                                      stdin=subprocess.DEVNULL,
                                      stderr=subprocess.DEVNULL)
        for line in out.decode("mbcs", "ignore").splitlines():
            parts = line.split()
            if len(parts) >= 5 and parts[1].endswith(":%d" % port) and parts[3].upper() == "LISTENING":
                try:
                    return int(parts[4])
                except ValueError:
                    continue
    except Exception:
        pass
    return 0


def _kill_pid(pid):
    """连同子进程一起结束（WebView2 的渲染进程挂在它下面，不清理会残留）。"""
    if os.name != "nt" or not pid:
        return False
    import subprocess
    try:
        subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"],
                       creationflags=0x08000000,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       timeout=10)
        return True
    except Exception:
        return False


def _activate_existing():
    """已有实例在跑时，把它的窗口提到前台。

    返回 True 必须是真的把窗口摆到了用户眼前；拿不准就返回 False，
    让调用方另开一个窗口——宁可多一个窗口，也不能出现「双击图标没反应」。
    """
    if os.name != "nt":
        return False
    import ctypes
    u = ctypes.windll.user32
    h = _find_hwnd(APP_TITLE, timeout=2.0)
    if not h:
        return False
    try:
        u.ShowWindow(h, 5)          # SW_SHOW：窗口被藏起来也能重新显示
        if u.IsIconic(h):
            u.ShowWindow(h, 9)      # SW_RESTORE
        _ensure_on_screen(h)
        u.BringWindowToTop(h)
        # Windows 只允许「用户正在操作」的进程抢前台，否则 SetForegroundWindow 静默失败。
        # 先模拟一次 ALT 按下/抬起，系统就认为有用户输入，前台锁随之解除。
        VK_MENU, KEYEVENTF_KEYUP = 0x12, 0x0002
        u.keybd_event(VK_MENU, 0, 0, 0)
        u.keybd_event(VK_MENU, 0, KEYEVENTF_KEYUP, 0)
        u.SetForegroundWindow(h)
        u.SwitchToThisWindow(h, True)
        time.sleep(0.2)
        # 只有「可见 + 确实拿到了前台」才算成功
        return bool(u.IsWindowVisible(h)) and u.GetForegroundWindow() == h
    except Exception:
        return False


def _has_window():
    """当前是否真的有一个能看见的工作台窗口（不看进程表里的缓存句柄）。"""
    if os.name != "nt":
        return True
    return bool(_find_hwnd(APP_TITLE, timeout=0.8))


def main():
    _fix_streams()
    _dpi_aware()

    if not _prepare():
        _msg = ("没有找到数据目录，或看板生成失败。\n\n"
                "请确认本程序位于完整的工作台文件夹内，\n"
                "该文件夹里应当有：data（或 data_template）、template.html 等文件。\n\n"
                "详细原因见：" + LOG_PATH)
        _log(_msg)
        if os.name == "nt":
            try:
                import ctypes
                ctypes.windll.user32.MessageBoxW(None, _msg, APP_TITLE, 0x10)
            except Exception:
                pass
        return 1

    import server
    url = _start_url(server.PORT)
    httpd = None
    try:
        httpd = server.start_server()
        if httpd is None:
            _log("检测到已有实例在运行：%s" % url)
            if _activate_existing():
                _log("已把现有窗口带到前台，本次启动不再新开窗口。")
                return 0
            if _has_window():
                # 窗口确实在，只是没能抢到前台（被别的窗口压着），再开一个窗口给用户
                _log("窗口存在但没能提到前台，另开一个窗口连过去。")
            else:
                # 端口被占、却一个窗口都没有：多半是旧实例正在退出（窗口刚被关、
                # 进程还没走完），或上次没退干净的僵尸。直接开窗口必然「拒绝连接」。
                pid = _pid_on_port(server.PORT)
                if pid and pid != os.getpid():
                    _log("端口被没有窗口的进程占用（pid=%d），清理后等待端口释放。" % pid)
                    _kill_pid(pid)
                for _ in range(6):
                    time.sleep(1.0)
                    httpd = server.start_server()
                    if httpd is not None:
                        _log("旧实例已让出端口，自己接管服务：%s" % url)
                        break
                if httpd is None:
                    # 还是抢不到 8787：换备用端口自己起服务。宁可换个端口，
                    # 也绝不能开一个注定「127.0.0.1 拒绝连接」的空窗口。
                    for p in (server.PORT + 1, server.PORT + 2):
                        httpd = server.start_server(port=p)
                        if httpd is not None:
                            url = _start_url(p)
                            _log("主端口 %d 一直被占，改用备用端口 %d：%s" % (server.PORT, p, url))
                            break
                if httpd is None:
                    _log("服务始终没起来，只能连现有实例（可能显示连接失败）。")
        else:
            _log("服务已启动：%s" % url)

        try:
            _run_webview(url)
            _stop_window_guard_flag()
            _log("窗口已关闭，正在退出。")
        except Exception:
            _log("WebView2 窗口不可用，改用 Edge 应用窗口：\n" + traceback.format_exc())
            try:
                if not _run_edge_app(url):
                    raise RuntimeError("未找到 Microsoft Edge")
            except Exception:
                _log("Edge 应用窗口也不可用，改用默认浏览器：\n" + traceback.format_exc())
                _run_browser(url)
    finally:
        if httpd is not None:
            try:
                httpd.shutdown()
            except Exception:
                pass
    return 0


if __name__ == "__main__":
    try:
        code = main()
    except Exception:
        _log("程序异常：\n" + traceback.format_exc())
        code = 1
    sys.exit(code)
