#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""日报确认弹窗 —— 工作日定时弹出，人工确认后落盘。

替代原来「计划任务 → 拉起 Kilo TUI → AI 预览 → 人工确认 → 提交」这条链
（见 .kilo/plans/ext/日报定时提交-v1.1.0-*.md 与 .kilo/scripts/submit-daily-report.ps1）。
本脚本**不依赖 Kilo、不依赖 DSH**，也不需要模型在场。

分工（刻意如此）
    本文件只做「壳」：收集输入、显示回执。
    日报的**格式校验、承继解析、落盘**全部回调 `lib/cli.js`（TypeScript 产物）。
    这样弹窗与 DSH 插件共用同一份判定逻辑，不会出现"弹窗说合规、工具说超标"。

用法
    python daily-report-popup.py [--date yyyy-mm-dd] [--root <日报根目录>] [--check]
    --check   只读校验：跑一遍 outline 并打印摘要后退出（不弹窗），用于自检与排错
    环境变量 DSH_DAILY_REPORT_ROOT 与 --root 同义（--root 优先）

退出码
    0  已保存
    2  取消 / 直接关窗
    3  启动失败（找不到 cli.js 或 node）
    1  其它异常
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

# --- 常量 -------------------------------------------------------------------

#: 本文件位于 <插件>/tools/，插件根是上一级。
PLUGIN_ROOT = Path(__file__).resolve().parent.parent
CLI = PLUGIN_ROOT / "lib" / "cli.js"

#: 与 src/config.ts 的 DEFAULT_REPORT_ROOT 保持一致（这里只是兜底，
#: 正常路径由 cli.js 解析 --root / 环境变量 / 默认值）。
DEFAULT_ROOT = r"D:\www\xt-api\.kilo\daily_reports"

#: 单条字数提示阈值（与 src/config.ts 的 itemSoftChars 一致，仅用于状态栏提示）。
SOFT_CHARS = 60

FONT = ("Microsoft YaHei UI", 10)
FONT_SMALL = ("Microsoft YaHei UI", 9)
FONT_MONO = ("Consolas", 10)


def fail_dialog(title: str, message: str) -> None:
    """在 GUI 完全不可用时，用系统弹窗把错误说清楚（而不是静默 exit）。"""
    try:
        import ctypes

        ctypes.windll.user32.MessageBoxW(0, message, title, 0x10)  # MB_ICONERROR
    except Exception:  # pragma: no cover - 连弹窗都起不来时只剩 stderr
        pass
    print(f"{title}: {message}", file=sys.stderr)


def run_cli(args: list[str], stdin_text: str | None = None) -> tuple[int, dict]:
    """调用 lib/cli.js，返回 (退出码, 解析后的 JSON)。

    为什么自己 decode 而不靠 text=True：Windows 上 subprocess 的文本模式按
    locale（cp936）解码，日报里的中文与全角括号会被解成乱码。这里一律拿
    bytes 再按 UTF-8 严格解码，并用 errors="replace" 兜住极端情况。
    """
    if not CLI.exists():
        raise RuntimeError(
            f"找不到 {CLI}\n先构建插件：node ..\\scripts\\pnpm.mjs -C . build"
        )

    completed = subprocess.run(
        ["node", str(CLI), *args],
        input=None if stdin_text is None else stdin_text.encode("utf-8"),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        cwd=str(PLUGIN_ROOT),
        shell=False,
    )

    raw = completed.stdout.decode("utf-8", errors="replace").strip()
    try:
        payload = json.loads(raw) if raw else {}
    except json.JSONDecodeError:
        payload = {
            "ok": False,
            "error": f"cli.js 输出不是 JSON（exit={completed.returncode}）：{raw[:400]}",
        }

    if completed.returncode != 0 and "error" not in payload:
        payload["error"] = completed.stderr.decode("utf-8", errors="replace").strip()[:400]

    return completed.returncode, payload


def build_window(args: argparse.Namespace) -> int:
    """组装并运行弹窗。返回进程退出码。"""
    import tkinter as tk
    from tkinter import messagebox, scrolledtext, ttk

    cli_args = ["outline"]
    if args.date:
        cli_args += ["--date", args.date]
    if args.root:
        cli_args += ["--root", args.root]

    _, outline = run_cli(cli_args)
    if not outline.get("ok"):
        fail_dialog("日报弹窗启动失败", str(outline.get("error", "outline 调用失败")))
        return 3

    target_date = outline["date"]
    weekday = outline.get("weekday", "")
    target_file = Path(outline["file"])
    exists = bool(outline.get("exists"))
    previous_file = outline.get("previousFile")
    previous_title = outline.get("previousTitle") or "（无）"
    draft_items: list[str] = list(outline.get("draftItems") or [])
    existing_text: str = outline.get("existing") or ""

    # AI 草稿：打开时就生成一次（可用 draftOnOpen=false 关掉）。
    # 它只用来**预填编辑器**——真正的校验与落盘仍在「保存并写盘」里走 write 子命令，
    # 所以模型出错最多是草稿不好，不会写坏文件。
    ai_note = ""
    ai_content = ""
    if not args.no_draft:
        _, draft = run_cli(
            ["draft", "--date", target_date, *(["--root", args.root] if args.root else [])]
        )
        if draft.get("ok") and draft.get("content"):
            ai_content = str(draft["content"])
            usage = draft.get("usage") or {}
            ai_note = (
                f"AI 草稿已生成（{draft.get('itemCount', 0)} 条，"
                f"{int(draft.get('durationMs', 0) / 1000)}s，"
                f"tokens {usage.get('prompt', '?')}+{usage.get('completion', '?')}）"
            )
        else:
            ai_note = f"AI 草稿未生成：{draft.get('error', '未知原因')}"

    root_window = tk.Tk()
    root_window.title(f"日报确认 · {target_date}（{weekday}）")
    root_window.geometry("980x720")
    root_window.minsize(760, 560)

    style = ttk.Style(root_window)
    try:
        style.theme_use("vista")
    except tk.TclError:
        pass

    # --- 顶部状态条 ---------------------------------------------------------
    header = ttk.Frame(root_window, padding=(12, 10, 12, 6))
    header.pack(fill="x")

    title = f"{target_date}（{weekday}）日报"
    if exists:
        title += "　·　该文件已存在"
    ttk.Label(header, text=title, font=("Microsoft YaHei UI", 13, "bold")).pack(anchor="w")

    origin = f"承继自：{Path(previous_file).name if previous_file else '（无历史日报）'}"
    if previous_file:
        origin += f"　末段标题：{previous_title}"
    ttk.Label(header, text=origin, font=FONT_SMALL, foreground="#555555").pack(anchor="w", pady=(2, 0))
    ttk.Label(header, text=str(target_file), font=("Consolas", 8), foreground="#777777").pack(anchor="w")

    ttk.Separator(root_window).pack(fill="x")

    body = ttk.Frame(root_window, padding=(12, 8, 12, 4))
    body.pack(fill="both", expand=True)

    # --- 承继清单（只读）---------------------------------------------------
    carry_label = f"本次预填的承继项（{len(draft_items)} 条，取自上一份未完成事项）"
    ttk.Label(body, text=carry_label, font=FONT).pack(anchor="w")

    carry_box = tk.Text(body, height=5, font=FONT_MONO, wrap="none", background="#f5f5f5")
    carry_box.pack(fill="x", pady=(2, 8))
    if draft_items:
        carry_box.insert("1.0", "\n".join(draft_items))
    else:
        carry_box.insert("1.0", "（上一份日报没有未完成事项）")
    carry_box.configure(state="disabled")

    # --- 今日待办（可编辑，真正落盘的内容；已带标题行）---------------------
    edit_label = ttk.Label(
        body,
        text=f"今日待办（确认后整段写入；标题行已给好，单条超过 {SOFT_CHARS} 字仅提示不拦）",
        font=FONT,
    )
    edit_label.pack(anchor="w")

    editor = scrolledtext.ScrolledText(body, font=FONT_MONO, wrap="word", undo=True)
    editor.pack(fill="both", expand=True, pady=(2, 6))

    if exists and existing_text.strip():
        # 已存在：让用户看到现状并可直接改，而不是拿空白覆盖掉已有内容。
        # （哪怕刚生成了 AI 草稿也不覆盖已写好的内容——草稿是"该写什么"的建议，
        #   已有文件才是"已经定稿的东西"，两者冲突时以定稿为准。）
        prefill = existing_text
        if ai_content:
            ai_note += "；文件已存在，未用草稿覆盖（可用「重新生成草稿」按钮取用）"
    elif ai_content:
        prefill = ai_content
    else:
        prefill = "\n".join([f"{target_date}（今日待办）", *draft_items])
    editor.insert("1.0", prefill)
    editor.focus_set()

    # --- 底部按钮与状态 ------------------------------------------------------
    footer = ttk.Frame(root_window, padding=(12, 4, 12, 10))
    footer.pack(fill="x")

    status = ttk.Label(footer, text="", font=FONT_SMALL, foreground="#1a6b1a", wraplength=700, justify="left")
    status.pack(anchor="w", pady=(0, 6))

    buttons = ttk.Frame(footer)
    buttons.pack(fill="x")

    result: dict[str, int] = {"code": 2}

    def read_editor() -> str:
        """取出编辑器内容，统一换行并去掉末尾空白。"""
        return editor.get("1.0", "end").replace("\r\n", "\n").rstrip()

    def set_status(text: str, ok: bool) -> None:
        status.configure(text=text, foreground="#1a6b1a" if ok else "#b00020")

    def do_draft() -> None:
        """重新生成 AI 草稿并覆盖编辑器内容。

        覆盖前先问一句：编辑器里可能已经有手工改过的条目，直接盖掉会丢东西。
        """
        current = read_editor()
        if current.strip() and not messagebox.askyesno(
            "重新生成草稿",
            "将用新生成的草稿替换编辑框里的现有内容（已有文件不会被改动）。继续？",
            parent=root_window,
        ):
            return

        set_status("正在生成草稿……", ok=True)
        root_window.update_idletasks()

        _, payload = run_cli(
            ["draft", "--date", target_date, *(["--root", args.root] if args.root else [])]
        )
        if not payload.get("ok"):
            set_status(f"草稿生成失败：{payload.get('error')}", ok=False)
            return

        editor.delete("1.0", "end")
        editor.insert("1.0", str(payload.get("content", "")))
        usage = payload.get("usage") or {}
        set_status(
            f"草稿已生成：{payload.get('itemCount', 0)} 条，"
            f"{int(payload.get('durationMs', 0) / 1000)}s，"
            f"tokens {usage.get('prompt', '?')}+{usage.get('completion', '?')}",
            ok=True,
        )

    def do_save() -> None:
        content = read_editor()
        if not content.strip():
            set_status("内容为空，没有可写入的条目。", ok=False)
            return

        code, payload = run_cli(
            ["write", "--date", target_date, *(["--root", args.root] if args.root else [])],
            stdin_text=content,
        )

        if not payload.get("ok"):
            errors = payload.get("errors") or [str(payload.get("error", "写入失败"))]
            set_status("未写入（格式不合规）：\n" + "\n".join(f"· {line}" for line in errors), ok=False)
            return

        softs = payload.get("softs") or []
        message = f"已写入 {payload.get('itemCount', 0)} 条 → {payload.get('file')}"
        if softs:
            message += "\n提示：" + "；".join(softs[:3])
        set_status(message, ok=True)

        if not payload.get("hasSecondSegment"):
            # 只有一段：多半是漏了「昨日进度」回顾。不拦，但说清楚。
            messagebox.showwarning(
                "只检测到一段",
                "本次写入只含一个标题段。\n"
                "按日报口径通常需要两段：「{上一工作日}（昨日进度）」+「{当日}（今日待办）」。\n"
                "已按现状写入，如需补回顾段请改完再保存一次。",
                parent=root_window,
            )
            return

        result["code"] = 0
        root_window.destroy()

    def do_copy() -> None:
        """把**编辑器里的当前内容**转成平台报送文本放进剪贴板。

        经临时文件回调 cli.js 的 `submit-text --file`，而不是在 Python 里再实现
        一遍 HTML 转义与分段：报送口径与 DSH 侧必须完全一致。
        """
        content = read_editor()
        if not content.strip():
            set_status("内容为空，没有可复制的文本。", ok=False)
            return

        temp_path = Path(tempfile.gettempdir()) / f"daily-report-submit-{os.getpid()}.txt"
        try:
            temp_path.write_text(content, encoding="utf-8")
            _, payload = run_cli(["submit-text", "--file", str(temp_path)])
        finally:
            temp_path.unlink(missing_ok=True)

        if not payload.get("ok"):
            set_status(f"生成报送文本失败：{payload.get('error')}", ok=False)
            return

        root_window.clipboard_clear()
        root_window.clipboard_append(payload.get("text", ""))
        set_status("已复制报送文本到剪贴板（两段各条一个 <p>，尖括号已转义）。", ok=True)

    def do_open_dir() -> None:
        folder = target_file.parent
        folder.mkdir(parents=True, exist_ok=True)
        os.startfile(str(folder))  # noqa: S606 - Windows 专用，打开资源管理器

    def do_cancel() -> None:
        result["code"] = 2
        root_window.destroy()

    ttk.Button(buttons, text="保存并写盘", command=do_save, width=16).pack(side="left")
    ttk.Button(buttons, text="重新生成草稿", command=do_draft, width=14).pack(side="left", padx=(8, 0))
    ttk.Button(buttons, text="复制报送文本", command=do_copy, width=14).pack(side="left", padx=(8, 0))
    ttk.Button(buttons, text="打开目录", command=do_open_dir, width=10).pack(side="left", padx=(8, 0))
    ttk.Button(buttons, text="取消", command=do_cancel, width=10).pack(side="right")

    # 把 AI 草稿的状态显示出来（成功/失败都显示，失败时用户才知道为什么是空框）。
    if ai_note:
        set_status(ai_note, ok=bool(ai_content))

    # Ctrl+S 保存，Esc 取消 —— 长文编辑时最顺手的两个键。
    root_window.bind("<Control-s>", lambda _event: do_save())
    root_window.bind("<Escape>", lambda _event: do_cancel())
    root_window.protocol("WM_DELETE_WINDOW", do_cancel)

    root_window.mainloop()
    return result["code"]


def check_mode(args: argparse.Namespace) -> int:
    """只读自检：打印 outline 摘要，不弹窗。"""
    cli_args = ["outline"]
    if args.date:
        cli_args += ["--date", args.date]
    if args.root:
        cli_args += ["--root", args.root]

    code, outline = run_cli(cli_args)
    if not outline.get("ok"):
        print(f"失败：{outline.get('error')}", file=sys.stderr)
        return 1

    print(f"日期      ：{outline['date']}（{outline.get('weekday')}）")
    print(f"目标文件  ：{outline['file']}（{'已存在' if outline.get('exists') else '新建'}）")
    print(f"上一份    ：{outline.get('previousFile')}")
    print(f"末段标题  ：{outline.get('previousTitle')}")
    print(f"承继候选  ：{len(outline.get('candidates') or [])} 条")
    for line in outline.get("draftItems") or []:
        print(f"    {line}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="日报确认弹窗（校验与落盘回调 lib/cli.js）")
    parser.add_argument("--date", help="日报日期 yyyy-mm-dd，默认今天")
    parser.add_argument("--root", help="日报根目录，默认取 DSH_DAILY_REPORT_ROOT 或内置默认值")
    parser.add_argument("--check", action="store_true", help="只读自检，不弹窗")
    parser.add_argument("--no-draft", action="store_true", help="打开时不生成 AI 草稿（只用承继项预填）")
    args = parser.parse_args()

    if args.root is None:
        args.root = os.environ.get("DSH_DAILY_REPORT_ROOT") or None

    # 控制台默认代码页（cp936）会把中文摘要打成乱码；只影响 --check 的输出，
    # 不影响 GUI。显式切到 UTF-8。
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[union-attr]
    except Exception:
        pass

    try:
        if args.check:
            return check_mode(args)
        return build_window(args)
    except RuntimeError as error:
        fail_dialog("日报弹窗启动失败", str(error))
        return 3
    except Exception as error:  # noqa: BLE001 - 顶层兜底，必须让用户看到原因
        import traceback

        fail_dialog("日报弹窗异常", f"{error}\n\n{traceback.format_exc()[-1200:]}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
