# -*- coding: utf-8 -*-
"""打包发布版（绿色免安装 zip）。

用法：
    python make_release.py            # 生成 dist/辅导员工作台-v2.0.0-win64.zip
    python make_release.py 2.1.0      # 指定版本号

打出来的包里 **不含任何真实学生数据**：
- data/ 用的是 data_template 的空表结构（只有表头）
- 照片、备份、数据库、导出文件一律不带
真实数据请自己留在本机（或另行加密备份），不要上传 GitHub。
"""
import os
import shutil
import sys
import zipfile
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile

from app_paths import APP_HOME as HERE

DIST = os.path.join(HERE, "dist")
import version as _version

DEFAULT_VERSION = _version.VERSION

# 需要随包发布的源码与文档。文档在仓库里放在 docs/ 下，发布包里仍然摊在根目录，
# 这样用户解压后就在 exe 旁边看到「使用说明.md」，安装包的快捷方式也不用改路径。
# 每项可以是文件名，也可以是 (源路径, 包内文件名)。
FILES = [
    "launcher.py", "server.py", "build.py", "academic.py", "xlsx_io.py",
    "info_match.py", "ledger543.py", "ledger543_browser.py",
    "ledger543_extension.py", "ledger543_extension_browser.py",
    "requirements-ledger543.txt",
    # 数字学工的三个浏览器扩展随包分发（安装脚本会递归复制 extensions/ 子目录）
    "extensions/ledger543-filler", "extensions/ledger543-detector",
    "extensions/everyspeak-approval", "extensions/careersky-filler",
    "db_sync.py", "extract.py", "app_paths.py", "init_data.py", "verify.py",
    "version.py", "updater.py", "update.json",
    "template.html", "app.ico", "boot.html",
    ("docs/使用说明.md", "使用说明.md"),
    ("docs/字段说明.md", "字段说明.md"),
    ("docs/数据库说明.md", "数据库说明.md"),
    ("docs/543台账使用说明.md", "543台账使用说明.md"),
    ("docs/543台账插件使用说明.md", "543台账插件使用说明.md"),
    ("docs/543页面检测扩展.md", "543页面检测扩展.md"),
    ("docs/人人能讲3分钟审批插件.md", "人人能讲3分钟审批插件.md"),
    ("docs/就业网批量助手使用说明.md", "就业网批量助手使用说明.md"),
    "启动编辑模式.bat", "一键更新看板.bat", "同步数据库到看板.bat",
]
EXE_NAMES = ["辅导员工作台.exe"]
EMPTY_DIRS = ["photos", "photos_src", "备份"]

FIRST_RUN = """辅导员工作台 · 首次使用说明
========================================

一、直接打开看板
  双击「辅导员工作台.exe」→ 弹出独立窗口（和普通软件一样，不带浏览器界面）。
  关闭窗口 = 退出程序。服务只监听 127.0.0.1；常规功能本地运行，543需明确确认后提交学校。

二、没有 exe / 提示缺少 Python 时
  双击「启动编辑模式.bat」（需要电脑已安装 Python 3.9+，安装时勾选 Add to PATH）。

三、想让看板显示自己的数据
  1) 编辑模式下点右上角「导入表格」，选学生主表等 xlsx / csv；
  2) 点「导入成绩」上传教务「全校成绩查询」xlsx；
  3) 点「导入培养方案」上传「20xx级xx主修培养方案--方案内表现课程信息.xlsx」。
  数据会写进 data/ 目录下的 CSV / JSON，照片放进 photos_src/。

四、目录说明
  data/          数据表（首次为空表结构，导入后填充）
  photos_src/    学生电子照片（文件名含学号即可自动匹配）
  photos/        缩略图缓存（自动生成，可删）
  备份/          建议定期把 data/ 复制到这里

五、注意
  常规工作台仅在本地运行。菜单「插件」下有三个二级页面：
    · 543台账：只做模板下载与 Excel/照片检查，不连接学校、不提交记录；
      正式填报用随包的 Edge 扩展 extensions/ledger543-filler。
    · 人人能讲三分钟：只放插件链接与使用教程；
      审批助手扩展在 extensions/everyspeak-approval。
    · 北森简历：只放插件链接与使用教程；
      就业网批量助手扩展在 extensions/careersky-filler。
  三个扩展都随安装包分发，但不会自动装进浏览器：需在 Edge 打开
  edge://extensions/ → 开发人员模式 → 加载解压缩的扩展，选择对应目录。
  安装步骤分别见「543台账使用说明.md」「人人能讲3分钟审批插件.md」「就业网批量助手使用说明.md」。
  data/ledger543/ 仅含本地 Excel 检测快照。
  data/ 与 photos_src/ 含学生个人信息，
  请勿上传到 GitHub、网盘公开链接或任何公网位置。
"""


def copytree_files(root, dst):
    ok, miss = 0, []
    for item in FILES:
        rel, name = item if isinstance(item, tuple) else (item, item)
        src = os.path.join(root, rel)
        if os.path.isfile(src):
            shutil.copy2(src, os.path.join(dst, name))
            ok += 1
        elif rel == "extensions/ledger543-detector" and os.path.isdir(src):
            # 仅发布扩展白名单静态源码，绝不递归带入测试、凭据、用户数据。
            from ledger543_extension import static_extension_files
            target = Path(dst) / name
            for child, source in static_extension_files(src):
                output = target / child
                output.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, output)
            ok += 1
        elif rel == "extensions/ledger543-filler" and os.path.isdir(src):
            # 独立填报扩展：只发运行时必需文件，不带测试/打包脚本。
            # 三种台账模板都要带（panel.js 里 talk/dorm/family 分别引用）。
            target = Path(dst) / name
            target.mkdir(parents=True, exist_ok=True)
            for child in ["manifest.json", "bg.js", "panel.js", "panel.html",
                          "panel.css", "pageops.js", "xlsx.js", "template.xlsx",
                          "template-dorm.xlsx", "template-family.xlsx"]:
                source = os.path.join(src, child)
                if os.path.isfile(source):
                    shutil.copy2(source, target / child)
            ok += 1
        elif rel == "extensions/everyspeak-approval" and os.path.isdir(src):
            # 人人能讲三分钟：只发运行时必需文件，不带测试/打包脚本。
            target = Path(dst) / name
            target.mkdir(parents=True, exist_ok=True)
            for child in ["manifest.json", "bg.js", "content.js", "pageop.js",
                          "panel.css", "panel.html"]:
                source = os.path.join(src, child)
                if os.path.isfile(source):
                    shutil.copy2(source, target / child)
            ok += 1
        elif rel == "extensions/careersky-filler" and os.path.isdir(src):
            # 北森简历：只发运行时必需文件，不带 localdata 样例、测试与本机数据。
            target = Path(dst) / name
            target.mkdir(parents=True, exist_ok=True)
            for child in ["manifest.json", "bg.js", "pageops.js", "panel-content.js",
                          "panel.html", "panel.css", "xlsx.js", "xlsx-write.js",
                          "schema.js", "runner.js", "controller.js", "template.xlsx",
                          "make-template.py"]:
                source = os.path.join(src, child)
                if os.path.isfile(source):
                    shutil.copy2(source, target / child)
            ok += 1
        else:
            miss.append(rel)
    return ok, miss


def ledger543_spec_source(root):
    """可跟踪的构建配置：不依赖被*.spec忽略的本机spec改动。"""
    return "ROOT = %r\n" % str(root) + '''
import os
from PyInstaller.utils.hooks import collect_all
datas = [(os.path.join(ROOT, 'app.ico'), '.')]
binaries = []
hiddenimports = ['webview.platforms.edgechromium', 'webview.platforms.winforms',
                 'updater', 'version', 'academic', 'ledger543', 'ledger543_browser', 'playwright.sync_api']
for package in ('webview', 'clr_loader', 'pythonnet', 'playwright'):
    data, binary, hidden = collect_all(package)
    datas += [item for item in data if '.local-browsers' not in item[0]]
    binaries += [item for item in binary if '.local-browsers' not in item[0]]
    hiddenimports += hidden
a = Analysis([os.path.join(ROOT, 'launcher.py')], pathex=[ROOT], binaries=binaries,
             datas=datas, hiddenimports=hiddenimports, hookspath=[], hooksconfig={},
             runtime_hooks=[], excludes=[], noarchive=False, optimize=0)
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, a.binaries, a.datas, [], name='辅导员工作台', debug=False,
          bootloader_ignore_signals=False, strip=False, upx=True, upx_exclude=[],
          runtime_tmpdir=None, console=False, disable_windowed_traceback=False,
          argv_emulation=False, target_arch=None, codesign_identity=None,
          entitlements_file=None, icon=[os.path.join(ROOT, 'app.ico')])
'''


def build_ledger543_exe(staging=None):
    """显式Windows重构建入口；独立venv/staging，失败即抛异常，绝不退回旧exe。

    python make_release.py --build-ledger543 --staging D:\\build-staging
    仅构建、不发布；--with-ledger543 则使用本次新exe生成绿色版。
    不运行playwright install，不覆盖仓库根目录或用户现有exe。
    """
    if os.name != "nt":
        raise RuntimeError("543桌面exe必须在Windows上构建（当前未构建，不能复用旧exe冒充）")
    root = Path(__file__).resolve().parent
    parent = Path(staging).resolve() if staging else root / ".ledger543-staging"
    parent.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="build-", dir=parent))
    spec = work / "ledger543.spec"
    spec.write_text(ledger543_spec_source(root), encoding="utf-8")
    subprocess.run([sys.executable, "-m", "venv", str(work / "venv")], check=True)
    python = work / "venv" / "Scripts" / "python.exe"
    subprocess.run([str(python), "-m", "pip", "install", "pyinstaller>=6", "pywebview>=5",
                    "pythonnet>=3", "Pillow>=10", "-r", str(root / "requirements-ledger543.txt")], check=True)
    env = os.environ.copy()
    env["PLAYWRIGHT_BROWSERS_PATH"] = "0"
    # 使用上方可跟踪源码生成临时spec；不依赖仓库被忽略的本机spec。
    subprocess.run([str(python), "-m", "PyInstaller", "--noconfirm", "--clean",
                    "--distpath", str(work / "exe"), "--workpath", str(work / "work"),
                    str(spec)], cwd=root, env=env, check=True)
    exe = work / "exe" / EXE_NAMES[0]
    if not exe.is_file():
        raise RuntimeError("PyInstaller没有产生本次exe，拒绝使用旧exe")
    # 真实检查exe归档中的driver，而不是仅凭源码FILES宣称支持543。
    check = ("from PyInstaller.archive.readers import CArchiveReader; import sys; "
             "names=[n.replace(chr(92),'/') for n in CArchiveReader(sys.argv[1]).toc]; "
             "assert any(n.endswith('playwright/driver/node.exe') for n in names), 'missing Playwright Node driver'; "
             "assert any(n.endswith('playwright/driver/package/cli.js') for n in names), 'missing Playwright CLI'; "
             "assert not any('.local-browsers/' in n for n in names), 'unexpected bundled browser'")
    subprocess.run([str(python), "-c", check, str(exe)], check=True)
    manifest = {"exe_sha256": hashlib.sha256(exe.read_bytes()).hexdigest(), "sources": {}}
    for name in ("server.py", "launcher.py", "ledger543.py", "ledger543_browser.py", "make_release.py", "requirements-ledger543.txt"):
        manifest["sources"][name] = hashlib.sha256((root / name).read_bytes()).hexdigest()
    (exe.parent / "ledger543-build.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print("543新exe（未覆盖现有exe）:", exe)
    return str(exe.parent)


def build(version, exe_dir=None):
    out_dir = os.path.join(DIST, "辅导员工作台-v%s" % version)
    if os.path.isdir(out_dir):
        shutil.rmtree(out_dir)
    os.makedirs(out_dir)

    ok, miss = copytree_files(HERE, out_dir)
    print("复制源码/文档 %d 个" % ok)
    if miss:
        print("! 缺少文件（已跳过）:", "、".join(miss))

    # 空数据目录（仅表头，不含任何真实数据）
    tpl = os.path.join(HERE, "data_template")
    if os.path.isdir(tpl):
        shutil.copytree(tpl, os.path.join(out_dir, "data"))
        print("data/ <- data_template（%d 个空表）" % len(os.listdir(tpl)))
    else:
        print("! 没有 data_template 目录，发布包将缺少 data/ 空表结构")

    for d in EMPTY_DIRS:
        os.makedirs(os.path.join(out_dir, d), exist_ok=True)

    for exe in EXE_NAMES:
        src = os.path.join(exe_dir or HERE, exe)
        if os.path.isfile(src):
            shutil.copy2(src, os.path.join(out_dir, exe))
            print("已打包启动器:", exe, "%.1f MB" % (os.path.getsize(src) / 1048576))
        else:
            if exe_dir:
                raise RuntimeError("本次543构建exe缺失，停止发布，不复制旧exe")
            print("! 未找到 %s，发布包里将只能用 bat 启动" % exe)

    with open(os.path.join(out_dir, "首次使用说明.txt"), "w", encoding="utf-8-sig") as f:
        f.write(FIRST_RUN)
    readme = os.path.join(HERE, "README.md")
    if os.path.isfile(readme):
        shutil.copy2(readme, os.path.join(out_dir, "README.md"))

    zip_path = os.path.join(DIST, "辅导员工作台-v%s-win64.zip" % version)
    if os.path.exists(zip_path):
        os.remove(zip_path)
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for root, _, files in os.walk(out_dir):
            for fn in files:
                p = os.path.join(root, fn)
                z.write(p, os.path.relpath(p, DIST))
    print("\n完成：%s（%.1f MB）" % (zip_path, os.path.getsize(zip_path) / 1048576))
    print("可直接上传到 GitHub Releases，作为下载附件。")
    return zip_path


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="绿色版发布；543功能需显式Windows重构建，旧exe不会因复制源码自动升级")
    parser.add_argument("version", nargs="?", default=DEFAULT_VERSION)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--build-ledger543", action="store_true", help="仅在独立staging安装依赖并重构建exe，不发布")
    modes.add_argument("--with-ledger543", action="store_true", help="重构建并用本次exe发布；失败即停止，绝不复用旧exe")
    parser.add_argument("--staging", help="独立构建staging父目录，例如D:\\build-staging")
    args = parser.parse_args()
    if args.build_ledger543 or args.with_ledger543:
        exe_dir = build_ledger543_exe(args.staging)
        if args.with_ledger543:
            build(args.version, exe_dir=exe_dir)
    else:
        print("注意：旧流程只复制现有exe，不保证包含543驱动。543发布请使用 --with-ledger543。")
        build(args.version)
