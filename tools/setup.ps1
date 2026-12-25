<#
.SYNOPSIS
  daily-report 插件的一键部署/校验/卸载：把「DSH 读 git → 归纳 → 写日报」整条流水线装好。

.DESCRIPTION
  这条流水线有三段，本脚本把三段都覆盖：

    ①  证据 → 正文   在 DSH 里说「写日报」：daily_report 工具（取证，不写盘）
                     → 模型按自带口径归纳（承继昨日未完成 + 当天 git 提交）
                     → 预览确认 → 带 content 再调一次落盘
    ②  定时 → 人工确认   计划任务（工作日 18:30）→ tools\daily-report-popup.ps1
                     → Python 弹窗（预填承继项）→ 确认 → lib\cli.js 落盘
    ③  环境自检         构建产物、Python/tkinter、git 仓库与作者、profile 挂载

  两段的校验与落盘逻辑是**同一份**（src/daily.ts 编译出的 lib/），所以不会出现
  "弹窗说合规、工具说超标"。

.PARAMETER CheckOnly
  只做 ①③ 的自检（构建 + 冒烟 + CLI 取证 + 挂载检查），不注册任务、不建快捷方式。

.PARAMETER RegisterTask
  注册计划任务 DSH-DailyReport-Popup（工作日定点唤起弹窗）。

.PARAMETER CreateShortcut
  在开始菜单建「日报确认」快捷方式（-Force 调包装脚本，用于调休/补交）。

.PARAMETER Uninstall
  删除计划任务与快捷方式（不动插件代码与历史日报）。

.PARAMETER Time
  计划任务的触发时刻，默认 18:30。

.PARAMETER TaskName
  计划任务名，默认 DSH-DailyReport-Popup。

.PARAMETER SkipBuild
  跳过 install/typecheck/build（产物已是最新时用）。

.NOTES
  编码：本文件必须存为 **UTF-8 with BOM**。PowerShell 5.1 无 BOM 时按 ANSI(cp936)
  解析，中文注释会触发语法错误。另外全文不能用 `??`（PS7 语法，5.1 直接解析失败）。

  示例：
    # 装齐（构建 + 自检 + 注册任务 + 建快捷方式）
    powershell -NoProfile -ExecutionPolicy Bypass -File tools\setup.ps1 -RegisterTask -CreateShortcut

    # 只自检（改完代码想确认没坏）
    powershell -NoProfile -ExecutionPolicy Bypass -File tools\setup.ps1 -CheckOnly

    # 换时间 / 撤销
    powershell -NoProfile -ExecutionPolicy Bypass -File tools\setup.ps1 -RegisterTask -Time 17:30
    powershell -NoProfile -ExecutionPolicy Bypass -File tools\setup.ps1 -Uninstall
#>
[CmdletBinding()]
param(
    [switch]$CheckOnly,
    [switch]$RegisterTask,
    [switch]$CreateShortcut,
    [switch]$Uninstall,
    [string]$Time = '18:30',
    [string]$TaskName = 'DSH-DailyReport-Popup',
    [switch]$SkipBuild,
    # profile 名（web = 当前 GUI 用的那个）；用于把插件写进它的 cordis.patch.yml
    [string]$Profile = 'web'
)

$ErrorActionPreference = 'Stop'

# --- 路径推导：本脚本在 <插件>\tools\，插件根上一级，仓库根再上一级 -----------
$toolsDir  = Split-Path -Parent $MyInvocation.MyCommand.Path
$pluginDir = Split-Path -Parent $toolsDir
$repoDir   = Split-Path -Parent $pluginDir
$popupPs1  = Join-Path $toolsDir 'daily-report-popup.ps1'
$cliJs     = Join-Path $pluginDir 'lib\cli.js'
$pnpm      = Join-Path $repoDir 'scripts\pnpm.mjs'
$smoke     = Join-Path $toolsDir '..\scripts\smoke.mjs'

$shortcutDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$shortcutLn  = Join-Path $shortcutDir '日报确认.lnk'

function Write-Step([string]$Message) { Write-Host "`n=== $Message ===" -ForegroundColor Cyan }
function Write-Ok([string]$Message)   { Write-Host "  [OK]   $Message" -ForegroundColor Green }
function Write-Warn2([string]$Message) { Write-Host "  [警告] $Message" -ForegroundColor Yellow; $script:warningCount += 1 }
function Write-Bad([string]$Message)  { Write-Host "  [失败] $Message" -ForegroundColor Red }

$failures = @()
$warningCount = 0

function Invoke-Step([string]$Label, [scriptblock]$Action) {
    try {
        & $Action
        Write-Ok $Label
    } catch {
        Write-Bad "$Label → $($_.Exception.Message)"
        $script:failures += $Label
    }
}

<#
  调 lib/cli.js 并解析它输出的 JSON。

  为什么绕临时文件而不是直接管道给 ConvertFrom-Json：本机沙箱禁止以**管道 stdio**
  起子进程（实测 git 报 `spawnSync git EPERM`，node 同理）。让 cli.js 用 --out 把
  JSON 写进文件，PowerShell 再读文件，全程没有管道。
#>
function Invoke-CliJson([string[]]$CliArgs) {
    $outFile = Join-Path $env:TEMP ('dr-setup-' + [guid]::NewGuid().ToString('N') + '.json')
    try {
        & node $cliJs @CliArgs --out $outFile | Out-Null
        if (-not (Test-Path -LiteralPath $outFile)) { throw "cli.js 没有产出 $outFile" }
        $text = [System.IO.File]::ReadAllText($outFile, [System.Text.UTF8Encoding]::new($false))
        return $text | ConvertFrom-Json
    } finally {
        Remove-Item -LiteralPath $outFile -Force -ErrorAction SilentlyContinue
    }
}

# --- 卸载分支：只删任务与快捷方式，早退 -------------------------------------
if ($Uninstall) {
    Write-Step "卸载计划任务与快捷方式"

    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
        Invoke-Step "删除计划任务 $TaskName" { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false }
    } else {
        Write-Warn2 "计划任务 $TaskName 不存在，跳过"
    }

    if (Test-Path -LiteralPath $shortcutLn) {
        Invoke-Step '删除开始菜单快捷方式「日报确认」' { Remove-Item -LiteralPath $shortcutLn -Force }
    } else {
        Write-Warn2 '开始菜单快捷方式不存在，跳过'
    }

    Write-Host "`n插件代码与历史日报**没有**被改动。"
    exit 0
}

# --- ① 构建与产物 ------------------------------------------------------------
if (-not $SkipBuild) {
    Write-Step '构建插件（install / typecheck / build）'
    Invoke-Step '安装依赖' { & node $pnpm -C $pluginDir install | Out-Null }
    Invoke-Step '类型检查' { & node $pnpm -C $pluginDir typecheck | Out-Null }
    Invoke-Step '构建产物' { & node $pnpm -C $pluginDir build | Out-Null }
} else {
    Write-Step '构建（已跳过 -SkipBuild）'
}

Write-Step '产物检查'
foreach ($file in @($cliJs, (Join-Path $pluginDir 'lib\index.js'))) {
    if (Test-Path -LiteralPath $file) { Write-Ok "存在 $(Split-Path -Leaf $file)" }
    else { Write-Bad "缺少 $file"; $failures += "缺产物 $file" }
}

if (Test-Path -LiteralPath $smoke) {
    Invoke-Step '冒烟校验（产物形状）' { & node $smoke $pluginDir | Out-Null }
}

# --- ③ 环境自检 --------------------------------------------------------------
Write-Step '环境自检：Python / tkinter'

$pythonExe = (Get-Command python -ErrorAction SilentlyContinue)
if (-not $pythonExe) {
    Write-Bad 'PATH 里找不到 python —— 定时弹窗需要它'
    $failures += 'python 缺失'
} else {
    Write-Ok "python → $($pythonExe.Source)"
    try {
        $tk = & python -c "import tkinter;print('Tk',tkinter.TkVersion)" 2>&1
        Write-Ok "tkinter $tk"
    } catch {
        Write-Bad 'tkinter 不可用 —— 弹窗无法显示'
        $failures += 'tkinter 缺失'
    }
}

Write-Step '自检：日报根目录 / git 证据 / 承继'

try {
    $json = Invoke-CliJson @('outline', '--no-git')
    Write-Ok "目标日报 $($json.file)"
    Write-Ok "承继来源 $($json.previousFile)"
    Write-Ok "承继候选 $($json.candidates.Count) 条"
} catch {
    Write-Bad "CLI outline 失败 → $($_.Exception.Message)"
    $failures += 'CLI outline'
}

try {
    $gitJson = Invoke-CliJson @('outline')
    if ($gitJson.git.ok) {
        $scope = if ($gitJson.git.filteredByAuthor) { "仅 $($gitJson.git.author)" } else { '含他人提交' }
        Write-Ok "git 证据 $($gitJson.git.total) 次提交（$scope），仓库 $($gitJson.git.repo)"
    } else {
        Write-Warn2 "git 证据不可用：$($gitJson.git.reason)"
        Write-Warn2 '（不影响落盘，只是模型归纳时少了提交线索）'
    }
} catch {
    Write-Bad "git 证据调用失败 → $($_.Exception.Message)"
    $failures += 'git 证据'
}

# --- profile 挂载：检查 + 自动补写（带 ?v= 时间戳）--------------------------
Write-Step "DSH profile 挂载（$Profile）"

$patchFile = Join-Path $env:USERPROFILE ".dsh\profiles\$Profile\cordis.patch.yml"
$libUrl    = 'file:///' + ($pluginDir.Replace('\', '/')) + '/lib/index.js'

if (-not (Test-Path -LiteralPath $patchFile)) {
    Write-Warn2 "找不到 $patchFile（profile 名写错了？用 -Profile <名> 指定）"
} else {
    $patchText = [System.IO.File]::ReadAllText($patchFile, [System.Text.UTF8Encoding]::new($false))

    if ($patchText -match 'id:\s*yxl-dsh-daily-report') {
        # 已挂载：把 ?v= 换成新时间戳。
        # 为什么必须换：模块 URL 不变时 Node 复用 ESM 缓存 → 改了代码也不生效
        # （仓库 README 里记了这条实测）。
        $stamp = Get-Date -Format 'yyyyMMddHHmmss'
        $newLine = "      name: '$libUrl`?v=$stamp'"
        $updated = [regex]::Replace(
            $patchText,
            "(?m)^(\s*- id: yxl-dsh-daily-report\r?\n\s*name: ')[^']*(')",
            { param($m) $m.Groups[1].Value + $libUrl + '?v=' + $stamp + $m.Groups[2].Value }
        )

        if ($updated -ne $patchText) {
            try {
                [System.IO.File]::WriteAllText($patchFile, $updated, [System.Text.UTF8Encoding]::new($false))
                Write-Ok "已刷新 ?v=$stamp（保存后 HMR 免重启重挂载）"
            } catch {
                Write-Warn2 "写不进 $patchFile（权限？）：$($_.Exception.Message)"
                Write-Warn2 '需手工更新该行的 ?v= 或 name'
            }
        } else {
            Write-Ok '已挂载（无需变更）'
        }
        Write-Host "    $newLine" -ForegroundColor Gray
    } else {
        Write-Warn2 "patch 里没有 yxl-dsh-daily-report 条目，需手工追加（写文件要权限）："
        Write-Host "    - id: yxl-dsh-daily-report"
        Write-Host "      name: '$libUrl'"
    }
}

# --- ② 计划任务 --------------------------------------------------------------
if ($RegisterTask -and -not $CheckOnly) {
    Write-Step "注册计划任务：$TaskName（工作日 $Time）"

    $argument = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$popupPs1`""
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argument
    $trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday, Tuesday, Wednesday, Thursday, Friday -At $Time
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -DontStopOnIdleEnd

    Invoke-Step "注册 $TaskName" {
        if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
            Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        }
        Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger `
            -Settings $settings -Description '工作日定点弹出日报确认框（不依赖 Kilo）' | Out-Null
    }

    $info = Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($info) {
        Write-Ok "下次触发 $($info.NextRunTime)"
        Write-Host '  提示：手动触发一次 → Start-ScheduledTask -TaskName ' -NoNewline
        Write-Host $TaskName -ForegroundColor Gray
        Write-Host '  （注意会走 1 小时节流；想强制弹窗直接用 -Force 调包装脚本）' -ForegroundColor Gray
    }
}

# --- ② 开始菜单快捷方式 ------------------------------------------------------
if ($CreateShortcut -and -not $CheckOnly) {
    Write-Step '创建开始菜单快捷方式「日报确认」'

    Invoke-Step '写 .lnk' {
        if (-not (Test-Path -LiteralPath $shortcutDir)) { New-Item -ItemType Directory -Path $shortcutDir -Force | Out-Null }
        $shell = New-Object -ComObject WScript.Shell
        $lnk = $shell.CreateShortcut($shortcutLn)
        $lnk.TargetPath = 'powershell.exe'
        # -Force：调休上班日 / 补交时要能绕过周末与节流。
        $lnk.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$popupPs1`" -Force"
        $lnk.WorkingDirectory = $pluginDir
        $lnk.Description = '立即弹出日报确认框（忽略周末与节流）'
        $lnk.Save()
    }

    if (Test-Path -LiteralPath $shortcutLn) { Write-Ok "快捷方式 $shortcutLn" }
}

# --- 手工触发指引（CheckOnly 或装完后都打一遍）-------------------------------
Write-Step '手动唤醒方式'
Write-Host '  1) DSH 里说「写今天的日报」        → 取证 → 预览 → 你确认 → 落盘'
Write-Host '  2) 只弹窗（绕过节流）：'
Write-Host "       python `"$toolsDir\daily-report-popup.py`"" -ForegroundColor Gray
Write-Host '  3) 只看不写（排错）：'
Write-Host "       python `"$toolsDir\daily-report-popup.py`" --check" -ForegroundColor Gray
Write-Host '  4) 带节流地弹窗（等同定时触发）：'
Write-Host "       powershell -NoProfile -ExecutionPolicy Bypass -File `"$popupPs1`"" -ForegroundColor Gray

# --- 汇总 --------------------------------------------------------------------
if ($failures.Count -gt 0) {
    Write-Host "`n有 $($failures.Count) 项未通过：" -ForegroundColor Red
    $failures | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
    exit 1
}

Write-Host "`n全部检查通过。" -ForegroundColor Green
if ($warningCount -gt 0) {
    Write-Host "但有 $warningCount 项警告（见上），按提示处理后建议再跑一次自检。" -ForegroundColor Yellow
}
if (-not $RegisterTask -and -not $CheckOnly) {
    Write-Host '未注册计划任务；要定时提醒请加 -RegisterTask。' -ForegroundColor Yellow
}
exit 0
