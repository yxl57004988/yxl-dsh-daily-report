<#
.SYNOPSIS
  工作日定时唤起「日报确认弹窗」（不依赖 Kilo、不依赖 DSH）。

.DESCRIPTION
  接替原来的 .kilo\scripts\submit-daily-report.ps1：那条链是
  「计划任务 → Windows Terminal → Kilo TUI → daily-report agent → AI 预览 → 人工确认 → 提交平台」，
  本脚本把中间整条 Kilo 链换成 `tools\daily-report-popup.py` 一个原生弹窗：

      计划任务 → 本脚本（判周末/节流/记日志）→ python 弹窗 → 人工确认 → lib\cli.js 落盘

  日报的**格式校验、承继解析、写盘**全部由 lib\cli.js（TypeScript 产物）完成，
  Python 只负责收集输入，所以弹窗与 DSH 插件用的是同一份判定逻辑。

  与旧脚本一致的几条设计（都是踩过的坑）：
    1) 周末不触发（任务层已排除 + 本脚本兜住 StartWhenAvailable 的周末补跑）；
    2) 用**时间节流**而不是「按天一次性」标记：旧版按天标记让 18:30 的正式触发
       被白天的调试触发永久拦下（见 日报定时提交-v1.1.0 方案文档）；
    3) 致命错误不弹阻塞式 MessageBox：无人值守时弹窗会把脚本挂住直到被任务
       计划程序终止。

.NOTES
  手动测试（立即弹窗，忽略周末与节流）：
    powershell -NoProfile -ExecutionPolicy Bypass -File daily-report-popup.ps1 -Force

  编码要求：本文件必须存为 **UTF-8 with BOM**。PowerShell 5.1 在没有 BOM 时
  按 ANSI(cp936) 解析，中文注释里的某些字节会触发语法错误（旧脚本的注释里
  明确记了这条）。改文件时务必保留 BOM 且不要出现第二个 BOM。
#>
[CmdletBinding()]
param(
    # 日报根目录；留空则由 python 侧自行解析（环境变量 → 内置默认值）
    [string]$Root,

    # python 可执行文件；默认取 PATH 里的 python
    [string]$Python = 'python',

    # 启动节流（分钟）：距上次唤起不足该值则跳过；-Force 忽略
    [int]$ThrottleMinutes = 60,

    # 只打印将要执行的命令并写日志，不真正弹窗（排错用）
    [switch]$DryRun,

    # 日志/状态目录所在的工作区；留空则按 $Root 反推，再缺省用 D:\www\xt-api
    [string]$Workspace,

    # 绕过周末判断与节流（调休上班日 / 手工补交）
    [switch]$Force
)

$ErrorActionPreference = 'Stop'

# 本脚本位于 <插件>\tools\，插件根是上一级；仓库根再上一级。
$toolsDir  = Split-Path -Parent $MyInvocation.MyCommand.Path
$pluginDir = Split-Path -Parent $toolsDir
$repoDir   = Split-Path -Parent $pluginDir
$popup     = Join-Path $toolsDir 'daily-report-popup.py'
$cli       = Join-Path $pluginDir 'lib\cli.js'

# 日志与状态落在**日报工作区**（与旧脚本同址，便于对照历史）：
# 不能落在插件目录，否则换工作区/换机器时日志跟着插件跑，排查时找不到。
$workspace = 'D:\www\xt-api'
if ($Workspace) {
    $workspace = $Workspace
} elseif ($Root) {
    # $Root 形如 <工作区>\.kilo\daily_reports → 上两级即工作区。
    $resolved = [System.IO.Path]::GetFullPath($Root)
    $workspace = Split-Path -Parent (Split-Path -Parent $resolved)
} elseif ($env:DSH_DAILY_REPORT_ROOT) {
    $resolved = [System.IO.Path]::GetFullPath($env:DSH_DAILY_REPORT_ROOT)
    $workspace = Split-Path -Parent (Split-Path -Parent $resolved)
}
$logDir   = Join-Path $workspace '.kilo\scripts\logs'
$stateDir = Join-Path $workspace '.kilo\scripts\state'

foreach ($dir in @($logDir, $stateDir)) {
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
}

$logFile = Join-Path $logDir ('daily-report-popup-{0}.log' -f (Get-Date -Format 'yyyy-MM'))

function Write-Log([string]$Message) {
    Add-Content -LiteralPath $logFile -Value ('{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message) -Encoding UTF8
}

# 注意：这里不能用 `??`（PS7 语法）——本机计划任务跑的是 Windows PowerShell 5.1，
# 它会直接报 "Unexpected token '??'"，脚本连解析都过不去。
$rootLabel = if ($Root) { $Root } else { '(默认)' }
Write-Log ("触发：Force={0} DryRun={1} ThrottleMinutes={2} Root={3}" -f $Force, $DryRun, $ThrottleMinutes, $rootLabel)

# 1) 周末不触发（双重保险：任务触发器已排除，这里兜住 StartWhenAvailable 的补跑）
$isWeekend = (Get-Date).DayOfWeek -in @([System.DayOfWeek]::Saturday, [System.DayOfWeek]::Sunday)
if ($isWeekend -and -not $Force) {
    Write-Log '跳过：今天为周末（未指定 -Force）'
    exit 0
}

# 2) 依赖校验（只写日志不弹窗：无人值守时弹窗会挂住脚本）
if (-not (Test-Path -LiteralPath $popup)) {
    Write-Log "失败：找不到弹窗脚本 → $popup"
    exit 1
}
if (-not (Test-Path -LiteralPath $cli)) {
    Write-Log "失败：找不到 $cli —— 先构建插件：node `"$repoDir\scripts\pnpm.mjs`" -C `"$pluginDir`" build"
    exit 1
}

$pythonExe = (Get-Command $Python -ErrorAction SilentlyContinue)
if (-not $pythonExe) {
    Write-Log "失败：PATH 里找不到 $Python（可用 -Python 指定绝对路径）"
    exit 1
}

# 3) 时间节流：距上次唤起不足 $ThrottleMinutes 分钟则跳过
$stateFile = Join-Path $stateDir 'popup-launched.txt'
if ((Test-Path -LiteralPath $stateFile) -and -not $Force) {
    $lastText = ''
    try { $lastText = (Get-Content -LiteralPath $stateFile -Raw -Encoding UTF8).Trim() } catch { $lastText = '' }

    $lastTime = [datetime]::MinValue
    if ($lastText -and [datetime]::TryParse($lastText, [ref]$lastTime)) {
        $elapsed = [int]((Get-Date) - $lastTime).TotalMinutes
        if ($elapsed -lt $ThrottleMinutes) {
            Write-Log ("跳过：距上次唤起仅 {0} 分钟（上次 {1}），{2} 分钟内不重复弹窗" -f $elapsed, $lastText, $ThrottleMinutes)
            exit 0
        }
    } else {
        Write-Log ("警告：节流标记内容无法解析（{0}），按未唤起处理" -f $lastText)
    }
}

# 4) 组装并唤起弹窗（异步：任务本身立即结束，弹窗由用户处理）
$popupArgs = @($popup)
if ($Root) { $popupArgs += @('--root', $Root) }

Set-Content -LiteralPath $stateFile -Value (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') -Encoding UTF8

if ($DryRun) {
    Write-Log ("DRY-RUN：{0} {1}" -f $pythonExe.Source, ($popupArgs -join ' '))
    Write-Host ("{0} {1}" -f $pythonExe.Source, ($popupArgs -join ' '))
    exit 0
}

Write-Log ("唤起弹窗：{0} {1}" -f $pythonExe.Source, ($popupArgs -join ' '))
try {
    # 不加 -Wait：让任务立刻结束，否则任务计划程序会把状态记成"正在运行"。
    Start-Process -FilePath $pythonExe.Source -ArgumentList $popupArgs -WorkingDirectory $pluginDir | Out-Null
    Write-Log '唤起完成'
} catch {
    Write-Log ("失败：唤起弹窗异常 → {0}" -f $_.Exception.Message)
    exit 1
}

exit 0
