#!/usr/bin/env node
/**
 * 日报的命令行入口：把 `src/daily.ts` 的校验/落盘能力暴露给**非 DSH** 的调用方
 * （定时弹窗 `tools/daily-report-popup.py`、PowerShell 包装脚本、人工排查）。
 *
 * 为什么要这个文件：弹窗如果自己实现一遍格式校验，就会出现"Python 版说合规、
 * DSH 工具说超标"的两套判定。这里让两边共用同一份产物代码。
 *
 * 输入约定
 *   * 参数：`--help` / `--date` / `--root` / `--file` / `--out`
 *   * 正文：**优先 stdin**（整段读入，避免命令行长度限制与引号转义），
 *     没给 stdin 时读 `--file <路径>`
 *   * `--root` 缺省取 `DSH_DAILY_REPORT_ROOT`，再取本地配置里的 reportRoot（没有默认值；仍为空则报错）
 *
 * 输出约定
 *   * stdout：**只输出一段 JSON**（`{"ok":true,...}` / `{"ok":false,"error":...}`），
 *     让调用方稳定解析；用法与人类可读说明一律走 stderr
 *   * `--out <文件>`：同一段 JSON 同时写一份到文件（UTF-8），
 *     用于绕开 Windows 控制台代码页导致的管道乱码
 *   * 退出码：成功 0；用法/校验失败 1
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolveDailyConfig } from './config.js'
import type { DailyOptions } from './config.js'
import { collectDirectoryEvidenceList, renderDirectoryEvidence } from './directory.js'
import {
  collectGitEvidences,
  dateParts,
  draftDailyReport,
  ensureTitle,
  gitReposOf,
  lastSection,
  lintDailyContent,
  normalizeContent,
  parseWorkDate,
  pendingItems,
  previousWorkdayOf,
  readReportTail,
  renderGitEvidences,
  reportOutline,
  reportPaths,
  softWarnings,
  submissionText,
  validateReportTemplate,
  writeReport,
  type ReportOutline,
} from './daily.js'

/**
 * 解析后的命令行参数。
 *
 * 字段一律写成必需的 `string | undefined`（而不是 `date?: string`）：
 * `exactOptionalPropertyTypes` 下可选属性不允许被显式赋 `undefined`，
 * 而"`--date` 没给"恰恰要赋 `undefined`。
 */
interface CliArgs {
  /** 子命令；空串表示没给。 */
  command: string
  /** `--date`。 */
  date: string | undefined
  /** `--root`。 */
  root: string | undefined
  /** `--file`（正文文件，或 submit-text 的日报文件）。 */
  file: string | undefined
  /** `--out`（JSON 落盘路径）。 */
  out: string | undefined
  /** `--git-repo`（覆盖默认仓库目录）。 */
  gitRepo: string | undefined
  /** `--git-max`（最多列出多少条提交）。 */
  gitMax: number | undefined
  /** `--no-git`（不取 git 证据）。 */
  noGit: boolean
  /** `--save`（draft 生成后直接落盘）。 */
  save: boolean
}

const USAGE = `daily-report CLI —— 日报校验与落盘（与 DSH 插件共用同一份逻辑）

用法：
  node lib/cli.js outline [--date yyyy-mm-dd] [--root <目录>] [--out <文件>]
                          [--git-repo <仓库目录>] [--git-max <条数>] [--no-git]
      输出弹窗需要的现状 JSON：目标文件、已有内容、上一份日报与承继草稿，
      以及当天 git 提交证据（gitText 字段已渲染好）。

  node lib/cli.js draft [--date yyyy-mm-dd] [--root <目录>] [--out <文件>] [--save] [--no-git]
      取证 → 调大模型把当天 git 提交归纳成「今日待办」条目 → 输出草稿 JSON。
      --save 则在校验通过后直接落盘（覆盖整段）。
      模型与 key 取自 daily-report.config.json 的 llm 节（或环境变量）。

  node lib/cli.js write [--date yyyy-mm-dd] [--root <目录>] [--out <文件>] [--file <正文文件>]
      校验并写入（整段覆盖）。正文从 stdin 读（推荐），或从 --file 读。
      成功输出 {"ok":true,file,month,existed,changed,chars,itemCount,autoTitled,softs,submitText}

  node lib/cli.js check [--file <正文文件>]
      只做校验，不写盘。输出 {"ok":true,errors,softs,itemCount}

  node lib/cli.js submit-text [--file <日报文件>] [--root <目录>] [--date yyyy-mm-dd]
      把日报转成可粘贴的文本（每条一个 <p>，尖括号已转义）。

  node lib/cli.js --help

环境变量：
  DSH_DAILY_REPORT_ROOT   日报根目录；未设置时读取本地配置的 reportRoot（未配置目录会报错）
`

/**
 * 解析 `--key value` 形式的参数，并把第一个非选项参数当作子命令。
 * @param argv - `process.argv.slice(2)`。
 * @returns 解析结果；`--help` 归一成 `help` 子命令。
 */
function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = {
    command: '',
    date: undefined,
    root: undefined,
    file: undefined,
    out: undefined,
    gitRepo: undefined,
    gitMax: undefined,
    noGit: false,
    save: false,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!
    switch (token) {
      case '--help':
      case '-h':
        args.command = 'help'
        break
      case '--date':
        args.date = argv[i + 1]
        i += 1
        break
      case '--root':
        args.root = argv[i + 1]
        i += 1
        break
      case '--file':
        args.file = argv[i + 1]
        i += 1
        break
      case '--out':
        args.out = argv[i + 1]
        i += 1
        break
      case '--git-repo':
        args.gitRepo = argv[i + 1]
        i += 1
        break
      case '--git-max': {
        const raw = argv[i + 1]
        const parsed = Number(raw)
        args.gitMax = Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : undefined
        i += 1
        break
      }
      case '--no-git':
        args.noGit = true
        break
      case '--save':
        args.save = true
        break
      default:
        if (!token.startsWith('-') && args.command === '') args.command = token
        break
    }
  }

  return args
}

/**
 * 解析生效的日报根目录：`--root` > `DSH_DAILY_REPORT_ROOT` > 本地配置文件 reportRoot。
 * 没有任何默认目录；都为空时返回空串，由需要目录的子命令抛错提示。
 * @param fromArgs - `--root` 的取值。
 * @returns 根目录；未配置时为空串。
 */
function resolveRoot(fromArgs: string | undefined): string {
  const explicit = fromArgs?.trim()
  if (explicit !== undefined && explicit.length > 0) return explicit

  const fromEnv = process.env.DSH_DAILY_REPORT_ROOT?.trim()
  if (fromEnv !== undefined && fromEnv.length > 0) return fromEnv

  return resolveDailyConfig(undefined).reportRoot
}

/**
 * 校验 CLI 需要日报目录的子命令确实拿到了目录。
 * @param root - resolveRoot 的结果。
 * @returns 非空日报根目录。
 */
function requireCliReportRoot(root: string): string {
  if (root.length > 0) return root
  throw new Error(
    '未配置日报目录：请用 --root <目录> 指定，或设置环境变量 DSH_DAILY_REPORT_ROOT，' +
    '或先到「设置 → 日报 → 日报目录」选择/填写目录（本次未读写任何日报文件）。',
  )
}

/**
 * 解析目标日期：`--date` 缺省即今天。
 * @param fromArgs - `--date` 的取值。
 * @returns 已规范化的日期。
 */
function resolveDate(fromArgs: string | undefined): { date: string; month: string } {
  if (fromArgs === undefined || fromArgs.trim().length === 0) {
    const now = dateParts(new Date())
    return { date: now.date, month: now.month }
  }

  const parsed = parseWorkDate(fromArgs)
  if (parsed === undefined) {
    throw new Error(`--date 格式应为 yyyy-mm-dd 且日期真实存在，收到：${fromArgs}`)
  }
  return parsed
}

/**
 * 读取正文：stdin 优先，其次 `--file`。
 *
 * 为什么 stdin 优先：弹窗把整段中文正文经命令行传递要做引号与换行转义，
 * 在 Windows 上极易被拆参数；走管道则原样送达。
 * @param args - 已解析的参数。
 * @returns 原始正文。
 */
function readContent(args: CliArgs): string {
  if (!process.stdin.isTTY) {
    try {
      const piped = readFileSync(0, 'utf-8')
      if (piped.trim().length > 0) return piped
    } catch {
      // 没有管道输入（或不可读）→ 退回文件参数。
    }
  }

  const source = args.file
  if (source === undefined) throw new Error('未收到日报正文：请经 stdin 传入，或用 --file <路径> 指定。')
  return readFileSync(source, 'utf-8')
}

/**
 * 输出结果：`--out` 写文件（保证 UTF-8），stdout 同时给一份。
 * @param payload - 要输出的对象。
 * @param out - `--out` 的取值。
 */
function emit(payload: unknown, out: string | undefined): void {
  const text = JSON.stringify(payload)
  if (out !== undefined && out.trim().length > 0) writeFileSync(out, text, 'utf-8')
  process.stdout.write(`${text}\n`)
}

/**
 * CLI 侧的 git 证据文本：用设置（经本地镜像的 daily-report.config.json）里的
 * 多仓库与作者，允许 `--git-repo` / `--git-max` / `--no-git` 临时覆盖。
 * @param root - 日报根目录。
 * @param options - 生效配置。
 * @param date - 目标日期。
 * @param args - 命令行参数。
 * @returns 多个仓库的 git 证据文本（已拼接）；未启用或无内容时为空串。
 */
function cliGitText(root: string, options: DailyOptions, date: string, args: CliArgs): string {
  if (args.noGit || !options.includeGitEvidence) return ''
  const override = args.gitRepo?.trim()
  const repos = override !== undefined && override.length > 0 ? [override] : gitReposOf(options)
  const evidences = collectGitEvidences(root, date, {
    repos,
    author: options.gitAuthor.length > 0 ? options.gitAuthor : undefined,
    maxCommits: args.gitMax ?? options.gitMaxCommits,
    timeoutMs: 15_000,
  })
  return renderGitEvidences(evidences)
}

/**
 * CLI 侧的目录素材文本（支持多个目录）。
 * @param options - 生效配置。
 * @param date - 目标日期。
 * @returns 拼接后的目录证据文本；未启用时为空串。
 */
async function cliDirectoryText(options: DailyOptions, date: string): Promise<string> {
  if (!options.includeDirectoryEvidence) return ''
  const evidences = await collectDirectoryEvidenceList(options, date)
  return evidences.map(renderDirectoryEvidence).join('\n\n')
}

/**
 * 写入子命令。
 * @param args - 已解析的参数。
 * @param root - 生效根目录。
 * @returns 进程退出码。
 */
function runWrite(args: CliArgs, root: string): number {
  root = requireCliReportRoot(root)
  const workDate = resolveDate(args.date)
  const content = normalizeContent(readContent(args))
  if (content.length === 0) throw new Error('日报正文为空。')

  const options = resolveDailyConfig({ reportRoot: root })
  if (options.reportTemplate.length > 0) {
    const templateError = validateReportTemplate(options.reportTemplate)
    if (templateError !== undefined) throw new Error(`自定义日报模板不合法：${templateError}`)
  }
  const { body, autoTitled } = ensureTitle(content, workDate.date)

  const lint = lintDailyContent(body, options.reportTemplate)
  if (lint.errors.length > 0) {
    emit({ ok: false, error: '格式校验未通过', errors: lint.errors, softs: lint.softs }, args.out)
    return 1
  }

  const { file } = reportPaths(root, workDate)
  const existed = existsSync(file)
  const previous = existed ? readFileSync(file, 'utf-8') : undefined

  // 与 DSH 工具相反，这里**整段覆盖**：弹窗每次都给出完整的两段，
  // 追加会把上一轮保存的内容再叠一遍。
  const outcome = writeReport(root, workDate, body, false)
  const changed = previous === undefined || previous.trimEnd() !== `${body}`

  emit({
    ok: true,
    file: outcome.file,
    month: outcome.month,
    existed,
    changed,
    chars: outcome.chars,
    itemCount: lint.itemCount,
    autoTitled,
    softs: softWarnings(body, options.itemSoftChars),
    hasSecondSegment: lint.titleCount >= 2,
    submitText: submissionText(body),
  }, args.out)
  return 0
}

/**
 * 草稿子命令：取证 → 调大模型归纳 → （可选）落盘。
 *
 * 提示词与校验都在 `src/daily.ts`，本函数只负责把证据拼起来、把结果 JSON 出去，
 * 这样弹窗、计划任务、人工排查三条路拿到的是同一份产出。
 * @param args - 已解析的命令行参数。
 * @param root - 生效的日报根目录。
 * @returns 进程退出码。
 */
async function runDraft(args: CliArgs, root: string): Promise<number> {
  root = requireCliReportRoot(root)
  const workDate = resolveDate(args.date)
  const options = resolveDailyConfig({ reportRoot: root })
  const outline = reportOutline(root, workDate)
  const gitText = cliGitText(root, options, outline.date, args)
  // 素材目录来源：与设置页的开关一致（host 会把 volatile 值镜像进本地 JSON）。
  const directoryText = await cliDirectoryText(options, outline.date)

  const result = await draftDailyReport(options, {
    date: outline.date,
    previousWorkday: previousWorkdayOf(outline.date),
    ownItems: outline.draftItems,
    gitText,
    repo: gitReposOf(options).join('、'),
    ...(directoryText.length > 0 ? { directoryText } : {}),
    template: options.reportTemplate,
  })

  let written: string | undefined
  if (args.save) {
    const { body } = ensureTitle(result.content, workDate.date)
    const lint = lintDailyContent(body, options.reportTemplate)
    if (lint.errors.length > 0) {
      // 模型偶尔会写出超长/含细节的条目：明确拒绝并把它写的内容回给调用方改。
      emit({
        ok: false,
        error: 'AI 草稿未通过格式校验，未写入',
        errors: lint.errors,
        content: result.content,
      }, args.out)
      return 1
    }
    written = writeReport(root, workDate, body, false).file
  }

  emit({
    ok: true,
    date: outline.date,
    previousWorkday: previousWorkdayOf(outline.date),
    file: outline.file,
    written,
    content: result.content,
    items: result.items,
    itemCount: result.items.length,
    carriedCount: outline.draftItems.length,
    errors: result.lint.errors,
    softs: result.lint.softs,
    durationMs: result.durationMs,
    usage: result.usage,
    directoryText,
  }, args.out)
  return 0
}

/**
 * 主流程。
 *
 * 改成 async 是因为 `draft` 要等 HTTP 响应；其余子命令仍是纯同步逻辑。
 * @returns 进程退出码。
 */
async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2))

  if (args.command === 'help') {
    process.stderr.write(USAGE)
    return 0
  }
  if (args.command === '') {
    process.stderr.write(USAGE)
    return 1
  }

  const root = resolveRoot(args.root)

  switch (args.command) {
    case 'outline': {
      const reportRoot = requireCliReportRoot(root)
      const options = resolveDailyConfig({ reportRoot })
      const outline: ReportOutline = reportOutline(reportRoot, resolveDate(args.date))
      const directoryText = await cliDirectoryText(options, outline.date)
      const gitText = cliGitText(reportRoot, options, outline.date, args)
      emit({ ok: true, ...outline, gitText, directoryText }, args.out)
      return 0
    }

    case 'draft':
      return await runDraft(args, requireCliReportRoot(root))

    case 'write':
      return runWrite(args, requireCliReportRoot(root))

    case 'check': {
      const content = normalizeContent(readContent(args))
      const options = resolveDailyConfig({ reportRoot: root })
      const lint = lintDailyContent(content, options.reportTemplate)
      emit({ ok: lint.errors.length === 0, errors: lint.errors, softs: lint.softs, itemCount: lint.itemCount }, args.out)
      return lint.errors.length === 0 ? 0 : 1
    }

    case 'submit-text': {
      const text = args.file !== undefined
        ? readFileSync(args.file, 'utf-8')
        : readFileSync(reportPaths(requireCliReportRoot(root), resolveDate(args.date)).file, 'utf-8')
      emit({ ok: true, text: submissionText(text) }, args.out)
      return 0
    }

    default:
      throw new Error(`未知子命令：${args.command}`)
  }
}

// main 现在是 async（draft 要等 HTTP），所以用 Promise 链接；错误统一收敛成
// 一行 JSON + 非 0 退出码——调用方（弹窗/脚本）只需解析 stdout。
main().then(
  (code) => { process.exitCode = code },
  (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    process.stdout.write(`${JSON.stringify({ ok: false, error: message })}\n`)
    process.stderr.write(`daily-report: ${message}\n`)
    process.exitCode = 1
  },
)
