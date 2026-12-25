/**
 * Host 半边：把「每日日报」的写入与格式强校验做成 DSH 的工具。
 *
 * 设计要点：
 *
 *   1. **根目录必须配置**：用 `config.reportRoot`，可在设置页选择/填写；
 *      没有默认值，未配置时工具直接提示并终止，不会读写任何日报文件。
 *   2. **标题行必补**：只在正文自身没有标题行时补一行 `{日期}（今日待办）` 打头，
 *      保证每个写入块都能自证属于哪一段。
 *   3. **失败走抛错**：`execute` 的契约是"只返回 canonical JSON 值"，把 `❌ …`
 *      当正常返回值回给模型，模型分不清"写成了"和"被拒了"。
 *   4. **顺带喂承继清单**：把上一份日报的未完成条目附在回执里，省掉一次读文件。
 *
 * 同一个 `src/daily.ts` 还被 `src/cli.ts` 复用：**定时弹窗**（`tools/daily-report-popup.py`
 * + 计划任务）走的也是这份校验与落盘逻辑，避免出现两套判定。
 *
 * 硬约定（踩了就加载失败）：
 *   * `name` / `inject` / `apply` 必须是**具名导出**，不能写成 default；
 *   * DSH 0.3 起 volatile 字段在 apply 里是 `Volatile<T>`（要 `.get()`），普通字段仍是值；
 *     两种形状都交给 `resolveDailyConfig` 统一解引用（CLI / 测试仍传普通值）。
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  Config,
  REPORT_ROOT_MISSING_ERROR,
  mirrorSharedSettings,
  resolveDailyConfig,
  type DailyConfigInput,
  type DailyOptions,
  type PluginConfig,
} from './config.js'
import { collectDirectoryEvidenceList, directoryDirList, renderDirectoryEvidence } from './directory.js'
import { collectWorkspaceSessionEvidence, renderSessionEvidence } from './session.js'
import {
  DATE_RE,
  collectGitEvidences,
  ensureTitle,
  gitReposOf,
  lastSection,
  latestReportBefore,
  lintDailyContent,
  nextWorkdayOf,
  normalizeContent,
  parseWorkDate,
  pendingItems,
  previousWorkdayOf,
  readReportTail,
  reportOutline,
  reportPaths,
  renderGitEvidences,
  softWarnings,
  today,
  validateReportTemplate,
  writeReport,
  type DailyLint,
} from './daily.js'

/** Loader 条目的显示名。 */
export const name = 'yxl-dsh-daily-report'

/** 需要的服务；DSH 等它们就绪后才执行 apply。 */
export const inject = ['tools', 'systemPrompt']

export { Config }
export type { PluginConfig }

// 纯函数再导出：让 `import('.../lib/index.js')` 就能断言语义，不必为了
// 测一条正则去起插件上下文（本仓库的 scripts/smoke.mjs 走的就是产物层）。
export {
  DATE_RE,
  ITEM_FORBIDDEN,
  ITEM_MAX_CHARS,
  ITEM_RE,
  ITEM_SOFT_CHARS,
  REPORT_FILE_RE,
  TITLE_RE,
  dateParts,
  draftNextItems,
  ensureTitle,
  isPendingItem,
  lastSection,
  lastTitleLine,
  latestReportBefore,
  lintDailyContent,
  normalizeContent,
  parseSections,
  parseWorkDate,
  pendingItems,
  readReportTail,
  reportOutline,
  reportPaths,
  softWarnings,
  submissionText,
  today,
  weekdayOf,
  writeReport,
} from './daily.js'
export type { DailyLint, DateParts, ReportOutline, ReportSection, WriteOutcome } from './daily.js'
export { DEFAULT_REPORT_ROOT, resolveDailyConfig } from './config.js'
export type { DailyOptions } from './config.js'
export { enrichDirectoryImages, renderDirectoryEvidence, scanDirectory } from './directory.js'
export type { DirectoryEvidence, DirectoryItem, DirectoryScanOptions } from './directory.js'
export { collectSessionEvidence, renderSessionEvidence, sessionBlockText } from './session.js'
export type { SessionEvidence, SessionEvidenceMessage } from './session.js'

/** 返回值里最多列出的承继条目数，防止旧日报很长时把上下文灌满。 */
const MAX_PENDING_LINES = 15

/**
 * 本插件注册的系统提示段名。
 *
 * 带插件前缀：段名在 scope 内必须唯一，重复注册会抛错；用裸名 `daily-report`
 * 容易与将来的其它段撞名。
 */
export const DAILY_REPORT_SECTION = 'plugin:daily-report-guidance'

/**
 * 提示段的排序位。
 *
 * 9500：排在全部工具段（≤5000）之后、交付物引用（9000）附近，属于"补充规则"
 * 的区间；同时避开 `dsh-system-prompt` 的自留位（-1000 ~ 10200 里那些具名常量），
 * 不去和 harness 自己的段抢位置。外部插件的 order 只需是有限数即可。
 */
export const DAILY_REPORT_SECTION_ORDER = 9_500

/**
 * 把当天 git 证据转成回执里的一段文本。
 * @param options - 生效配置。
 * @param date - 目标日期。
 * @returns 文本块；未启用、非 git 仓库或当天无提交时返回空串。
 */
export function gitBlock(options: DailyOptions, date: string): string {
  const evidences = collectGitEvidences(options.reportRoot, date, {
    repos: gitReposOf(options),
    author: options.gitAuthor.length > 0 ? options.gitAuthor : undefined,
    maxCommits: options.gitMaxCommits,
  })
  const text = renderGitEvidences(evidences)
  return text.length > 0 ? `\n\n${text}` : ''
}

/**
 * 采集「目录素材」证据并渲染成文本块。
 *
 * 只在 `includeDirectoryEvidence` 打开时工作：扫描 → （可选）识别图片 → 渲染。
 * 任何问题都收敛成回执里的一行说明，不抛异常（素材目录写错不该让工具不可用）。
 * @param options - 当前生效配置。
 * @param date - 目标日期 `yyyy-mm-dd`。
 * @returns 以两个换行开头的文本块；未启用时返回空串。
 */
export async function directoryBlock(options: DailyOptions, date: string): Promise<string> {
  if (!options.includeDirectoryEvidence) return ''
  const dirs = directoryDirList(options)
  if (dirs.length === 0) {
    return '\n\n📁 目录素材：不可用 —— 未配置素材目录（到 设置 → 日报 里添加素材目录）'
  }
  const evidences = await collectDirectoryEvidenceList(options, date)
  if (evidences.length === 0) return ''
  return `\n\n${evidences.map(renderDirectoryEvidence).join('\n\n')}`
}

/**
 * 采集「DSH 会话」证据文本块。
 *
 * 会话数据来自 host 的 `ctx.sessionPersistence`（只读句柄）；没有勾选会话或
 * 服务不可用时只给出提示，不让工具报错。
 * @param ctx - 插件上下文（用于可选读取 sessionPersistence）。
 * @param options - 当前生效配置。
 * @param date - 目标日期。
 * @returns 以两个换行开头的文本块；未启用时返回空串。
 */
export async function sessionBlock(ctx: Context, options: DailyOptions, date: string): Promise<string> {
  if (!options.includeSessionEvidence) return ''
  if (options.sessionWorkspaceIds.length === 0) {
    return '\n\n💬 会话素材：已启用但还没有勾选工作区（到 设置 → 日报 里勾选）'
  }
  const getter = (ctx as unknown as { get?: (name: string) => unknown }).get
  const sessionPersistence = typeof getter === 'function' ? getter.call(ctx, 'sessionPersistence') : undefined
  const workspaceRegistry = typeof getter === 'function' ? getter.call(ctx, 'workspaceRegistry') : undefined
  const evidences = await collectWorkspaceSessionEvidence(workspaceRegistry, sessionPersistence, {
    workspaceIds: options.sessionWorkspaceIds,
    date,
    maxChars: options.sessionMaxChars,
    maxSessions: options.sessionMaxSessions,
  })
  if (evidences.length === 0) {
    return `\n\n💬 会话素材：所选工作区在 ${date} 没有可用的会话消息`
  }
  return `\n\n${renderSessionEvidence(evidences, date)}`
}

/**
 * 求下一个工作日的日期。
 *
 * 实现随 `previousWorkdayOf` 一起搬到了 `src/daily.ts`（草稿生成也要用，而 CLI
 * 不 import 本文件），这里只做转出，保持旧的调用路径可用。
 */
export { nextWorkdayOf as nextWorkday, previousWorkdayOf }

/**
 * 生成注册进系统提示的「日报口径」。
 *
 * 为什么要这段提示而不是只靠工具描述：DSH 没有等价的"项目提示词文件"，
 * 所以口径随插件走——装上插件，模型就知道该怎么写日报，不需要额外配置。
 *
 * 文本里的日期用**运行时求值**（而不是写死样例日期）：写死的日期过几天就会
 * 把模型带偏。
 * @param options - 生效配置。
 * @returns 提示段文本。
 */
export function guidanceText(options: DailyOptions, now: Date = new Date()): string {
  const current = today(now)
  const previousWorkday = previousWorkdayOf(current.date)
  const configured = options.reportRoot.length > 0

  return [
    '## 每日日报',
    '',
    ...(configured
      ? [
          `本机装了 yxl-dsh-daily-report 插件：日报落盘在 \`${options.reportRoot}\\{yyyy-mm}\\{yyyy-mm-dd}-日报.txt\`，` +
          '由 `daily_report` 工具写入。用户说「写日报 / 日报 / 提交日报」时按下面口径走。',
        ]
      : [
          '本机装了 yxl-dsh-daily-report 插件，但**当前尚未配置日报目录**。',
          '用户要求写日报时，请直接提示用户先到「设置 → 日报 → 日报目录」选择或填写目录；' +
          '在配置好之前不要调用 `daily_report`（调用会报错并终止，不会读写任何文件）。',
        ]),
    '',
    '### 先取证，再落笔',
    '1. **先不带 `content` 调一次 `daily_report`**：这是取证模式，**不写任何文件**，回执带回——',
    '   - 上一份日报里**未完成**的条目（承继清单）；',
    ...(options.includeSessionEvidence
      ? [`   - DSH 会话素材：已启用（勾选了 ${options.sessionWorkspaceIds.length} 个工作区；自动取目标日期有消息的会话）。`]
      : []),
    '   - 当天 git 提交（时间、标题、改动集中在哪些模块）。',
    '   不要自己拼 `git log` 命令，回执里的已经按日期过滤、按作者归纳好。',
    ...(options.includeDirectoryEvidence
      ? [`   - 目录素材：已启用（${directoryDirList(options).join('、') || '未选择目录'}），回执里带当日新建/修改的文本摘录与图片描述。`]
      : []),
    '2. 把证据归纳成条目：**模块 + 做了什么 + 结果 + <进度% 备注>**。',
    '   参考本机在用的写法：`1.【模块】-【事项】-【进度%，备注】`。',
    '',
    '### 两段式结构（固定）',
    '- 第一段标题用**上一份日报的真实日期**（不是"上一个工作日"）：如果 10-07 那天没有日报，' +
    '10-08 那份的标题就该写 `2026-09-30（昨日进度）`（真实来源日），而不是编一个 10-07 出来。',
    '- 第一段只列「上一份的今日待办」里**未完成**（<100% 或待定/待开发/需求有变）的事项，' +
    '**原文照抄、进度不变**；已完成的（100%）不再出现。',
    `- 第二段标题 \`{当日}（今日待办）\`：**先原样带入上面那几条（同序、同措辞）**，再追加当天新增。`,
    `  今天是 ${current.date}；上一份日报若是 ${previousWorkday}，第一段标题就是 ${previousWorkday}（昨日进度）。`,
    '- 已完成（100%）的事项不再重复出现在「昨日进度」段；当日完成/进展写在「今日待办」对应条目的进度或备注里，**不另起「今日进度」段**。',
    '- 进度必须带 `%`。',
    `- ⚠️ **同一天不要写第二遍**：文件已存在时**默认整份覆盖**（append 默认 false），因为它通常是修订；` +
    '但覆盖时必须传**完整两段**，只传新增条目会把旧内容抹掉。',
    '',
    '### 日报不承载技术细节',
    '以下内容**禁止**出现在条目里，它们只属于方案文档或执行结果：',
    '报错原文、异常堆栈、源码文件路径、绝对路径、分支名、`feat/fix/chore` 提交前缀、调试语句。',
    'git 证据是**归纳依据**，不是正文素材：`fix(现金流预测): 明细导出文件名按格子命名` 要转成' +
    '「【报表】-【现金流预测明细导出文件名按格子命名】-【100%】」。',
    '单条只写「模块 + 做了什么 + 结果」，除进度与必要备注（PR 号、待办状态）外不超过 ' +
    `${options.itemSoftChars} 字；硬上限 120 字，超了工具会**拒绝写入**。`,
    ...(options.reportTemplate.length > 0
      ? [
          '',
          '### 日报格式模板（设置 → 日报 可改，必须遵守）',
          '```text',
          options.reportTemplate,
          '```',
          '占位符：{{date}} {{weekday}} {{previousDate}} {{previousItems}} {{newItems}} {{items}}；',
          '请把占位符替换成实际内容。模板只管排版，条目行仍必须满足上面的硬性约束。',
        ]
      : []),
    '',
    '### 先预览、后落盘',
    '把要写的完整正文（两段）展示给用户确认，得到明确同意后再调 `daily_report` 写入；',
    '用户没确认就不要写。工具内部还有一道硬校验（禁用词 + 字数），被拒时按报错精简重试，不要绕过。',
    '',
    '### 手工入口',
    '工作日的定时确认弹窗调用的是同一份校验与落盘逻辑（`tools/daily-report-popup.py`），' +
    '与 `daily_report` 写的是同一个文件；两条路不要同时写同一天。',
  ].join('\n')
}

/**
 * 把工具参数收敛成字符串。
 *
 * DSH 工具参数的静态类型是 lossless-JSON（`string | number | boolean | 数组 | 对象`），
 * 不是 `string`。模型偶尔会把日期传成数字、把正文传成数组，直接 `.trim()`
 * 或拼进路径就会在工具内部炸掉。这里做一次显式收敛：
 *   * `undefined` / `null` → 空串（调用方按"未传"处理）
 *   * 字符串 → 原样
 *   * 数字 / 布尔 → 字面量
 *   * 其它（数组、对象）→ 空串，交给下游的"不能为空"分支报错，
 *     比把 `[object Object]` 写进日报正文安全
 * @param value - 工具收到的原始参数值。
 * @returns 可直接使用的字符串。
 */
export function coerceArg(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

/**
 * 拼出「上一份日报的未完成事项」提示块。
 * @param reportRoot - 日报根目录。
 * @param enabled - 配置开关。
 * @param beforeDate - 只考虑严格早于该日期的日报（今日再写时不该把今天当"上一份"）。
 * @returns 文本块；无历史或关闭开关时返回空串。
 */
export function pendingHint(reportRoot: string, enabled: boolean, beforeDate?: string): string {
  if (!enabled) return ''

  const latest = latestReportBefore(reportRoot, beforeDate)
  if (latest === undefined) return ''

  const tail = readReportTail(latest)
  if (tail === undefined) return ''

  // 只取末段（上一份的「今日待办」）：整份扫一遍会把「昨日进度」段的条目
  // 一起带进来，候选清单会成对重复。
  const section = lastSection(tail)
  const items = section === undefined ? [] : pendingItems(section.items.join('\n'))
  if (items.length === 0) {
    return `\n\n📋 上一份日报（${latest}）没有未完成事项。`
  }

  const shown = items.slice(-MAX_PENDING_LINES)
  const omitted = items.length - shown.length
  return (
    `\n\n📋 上一份日报（${latest}）的未完成事项（须原样承继，可更新进度）：\n` +
    shown.map((line) => `  ${line}`).join('\n') +
    (omitted > 0 ? `\n  …另有 ${omitted} 条，请自行读取该文件` : '')
  )
}

/**
 * 无 `content` 时的纯证据回执（**不写盘**）。
 *
 * 这是给模型的"取证"入口：先看清要承继什么、当天 git 动了哪些模块，
 * 再组织正文调第二次。没有它，模型只能靠"先传占位内容"取证——
 * 那会把占位内容真的写进日报。
 * @param options - 生效配置。
 * @param workDate - 目标日期。
 * @param weekday - 目标日期是今天时给中文星期，否则空串。
 * @param directoryBlock - 已渲染的目录素材证据块（放在 git 之后）。
 * @param sessionBlock - 已渲染的 DSH 会话证据块（放在最前面，用户要求会话优先）。
 * @returns 多行文本。
 */
export function renderEvidence(
  options: DailyOptions,
  workDate: { date: string; month: string },
  weekday: string,
  directoryBlock = '',
  sessionBlock = '',
): string {
  const reportRoot = requireReportRoot(options)
  const { file } = reportPaths(reportRoot, workDate)
  const pending = pendingHint(reportRoot, options.inlinePendingItems, workDate.date)
  const git = options.includeGitEvidence ? gitBlock(options, workDate.date) : ''

  const tail = readReportTail(file)

  // 第一段标题要用**上一份日报的真实日期**，不是"上一个工作日"。
  // 实测踩过：10-07 那天根本没有日报，若按"上一工作日"算，10-08 那份的标题会写成
  // `2026-10-07（昨日进度）`——凭空的日期，而正确写法是它真正的来源日 `2026-09-30`。
  const outline = reportOutline(reportRoot, workDate, { git: undefined })
  const previousDate = DATE_RE.exec(outline.previousTitle ?? '')?.[0]
  const headingDate = previousDate ?? previousWorkdayOf(workDate.date)

  const headingNote = previousDate === undefined
    ? `（没有更早的日报——第一段可留空或省略）`
    : `（来自上一份日报的真实日期；${outline.previousFile === undefined ? '' : `文件 ${outline.previousFile}`}）`

  return (
    '📄 日报取证（未写盘：本次没有传 content，因此没有改动任何文件）\n' +
    `- 目标文件：${file}（${tail === undefined ? '尚不存在' : '⚠️ 已存在，写入时**整份覆盖**（修订）；若要追加请显式 append:true'}）\n` +
    `- 该日期：${workDate.date}${weekday ? `（${weekday}）` : ''} | 上一个工作日：${previousWorkdayOf(workDate.date)}\n` +
    `- 第一段标题应为：\`${headingDate}（昨日进度）\`${headingNote}\n` +
    `- 条目写法：\`序号.【模块】-【事项】-【进度%，备注】\`（**不是** \`<进度%>\`，那是 09-14 之前的旧写法）；` +
    `单条 ≤ ${options.itemSoftChars} 字（硬上限 120 字）\n` +
    `- 下一步：按下面的证据组织「${headingDate}（昨日进度）」+「${workDate.date}（今日待办）」两段，` +
    '把完整正文展示给用户确认后，再用 `content` 调一次本工具写入。' +
    pending +
    sessionBlock +
    git +
    directoryBlock
  )
}

/**
 * 返回已配置的日报根目录；为空时抛出明确提示并终止当前工具调用。
 * @param options - 生效配置。
 * @returns 非空的日报根目录。
 */
export function requireReportRoot(options: DailyOptions): string {
  if (options.reportRoot.length > 0) return options.reportRoot
  throw new Error(REPORT_ROOT_MISSING_ERROR)
}

/**
 * 把一次写入渲染成面向模型的回执。
 * @param outcome - 写入的物理结果。
 * @param detail - 本次写入的语义细节。
 * @returns 多行文本。
 */
export function renderReceipt(
  outcome: { file: string; month: string; existed: boolean; appended: boolean; chars: number },
  detail: {
    workDate: string
    weekday: string
    autoTitled: boolean
    itemCount: number
    softs: string[]
    pending: string
    git: string
  },
): string {
  return (
    `✅ 日报已写入：${outcome.file}\n` +
    `- 日期：${detail.workDate}${detail.weekday ? `（${detail.weekday}）` : ''} | 目录：${outcome.month}（${outcome.existed ? '已存在' : '新建'}）\n` +
    `- 写入方式：${outcome.appended ? '追加（保留旧内容）' : '覆盖/新建'} | 合规条目：${detail.itemCount} 条\n` +
    `- 分段标题：${detail.autoTitled ? '自动补 `{日期}（今日待办）`' : '沿用正文首行的标题行'}\n` +
    `- 当前文件：${outcome.chars} 字节` +
    (detail.softs.length > 0 ? `\n- ⚠️ 建议精简：${detail.softs.join('；')}` : '') +
    detail.pending +
    detail.git
  )
}

/**
 * 注册 `daily_report` 工具。
 * @param ctx - 携带 `tools` 注册表的插件上下文。
 * @param config - 部署配置。
 */
export function apply(ctx: Context, config: DailyConfigInput | undefined): void {
  // 配置里有 volatile 字段（reportRoot / includeGitEvidence / 目录素材…）：
  // 每次操作都重新解引用，设置页保存后无需重启、也不用重挂插件。
  const readOptions = (): DailyOptions => resolveDailyConfig(config)
  const options = readOptions()

  ctx.tools.register(defineTool({
    name: 'daily_report',
    description:
      '写入每日日报到 {reportRoot}/{yyyy-mm}/{yyyy-mm-dd}-日报.txt（**必须先到 设置 → 日报 配置日报目录**；' +
      '没有默认目录，未配置时调用会报错并终止，不会写任何文件）。' +
      '【两种用法】（A）**不传 content**：只取证不写盘，回执带回上一份日报的未完成条目（须承继）' +
      '与当天 git 提交（含改动集中的模块）——先取证再落笔，不要让模型自己拼 git 命令；' +
      '参考来源可在 设置 → 日报 里选择：DSH 会话（勾选多个工作区即可，按 work_date 自动筛选当天会话）、' +
      'Git（可多仓库 / 指定作者）、目录素材（可多目录）；还支持自定义日报模板（reportTemplate）；' +
      '（B）传 content：校验后写入。' +
      '【另有机器出稿】需要不经对话直接出稿时，跑 `node lib/cli.js draft`（取证件 + 调大模型归纳，' +
      '加 --save 直接落盘）；定时弹窗打开时也会自动生成一次并预填，人工改完确认。' +
      '【内容格式强约束，必须遵守】（1）标题行须为 `yyyy-mm-dd（标签）`（如 `2026-10-08（今日待办）`），' +
      '其后为条目行 `序号.事项描述<进度% 备注>`（如 `1.修复CRM组织架构推送薪福通问题<100%>`）；' +
      '（2）正文自身没有标题行时，工具会补一行 `{日期}（今日待办）` 打头；' +
      '（3）进度百分比必须带 %；（4）文件已存在时**默认整份覆盖**（append 默认 false）；要追加必须显式 append=true。' +
      '（5）【未完成事项承继】上一工作日未完成（进度<100% 或标注待定/待开发/需求有变等）的事项必须原样带入今日条目，' +
      '可更新进度；已完成 <100%> 的事项不再重复。' +
      '（6）【两段式结构强约束】日报固定两段：第一段标题 `{上一工作日}（昨日进度）`——回顾上一工作日' +
      '「今日待办」中未完成的事项，原样列明作承继回顾（进度一般不变）；第二段标题 `{当日}（今日待办）`——' +
      '把昨日未完成事项原样带入（可在该条更新进度，或当日完成则标注 <100% 备注>），并追加当日新增事项。' +
      '禁止单独使用「今日进度」标题段：当日完成/进展一律在「今日待办」对应条目上以进度更新或 <100% ...> 体现；' +
      '昨日已完成（<100%>）事项也不得在「昨日进度」段重复出现。' +
      '（7）【简短直观强约束】单条只写「模块 + 做了什么 + 结果」，除进度与必要备注（如 PR 号、待办状态）外' +
      '不超过 60 字；禁止粘贴报错原文、异常堆栈、文件名/字段名清单、分支名、feat/fix 提交前缀等技术过程细节' +
      '（**git 证据只能作为归纳依据，不能原样抄进正文**），这些内容放方案文档或执行结果文件。' +
      '（8）写入前应先把完整正文展示给用户确认，得到同意后再带 content 调用本工具。',
    parameters: {
      content: {
        type: 'string',
        description:
          '日报正文（多行文本）。**不传则只取证不写盘**。传值时格式为：标题行 `yyyy-mm-dd（标签）`，' +
          '后续行 `序号.事项描述<进度% 备注>`；可含「昨日进度」与「今日待办」两个标题行。' +
          '条目必须简短直观：单条只写「模块 + 做了什么 + 结果」，除进度与必要备注外不超过 60 字；' +
          '禁止粘贴报错原文、堆栈、文件名/字段名清单、分支名等 git 技术细节（git 提交只作归纳依据）。',
      },
      work_date: {
        type: 'string',
        description: '日报日期 yyyy-mm-dd，默认今天。目录 {yyyy-mm} 与文件名 {yyyy-mm-dd}-日报.txt 由它推导。',
      },
      append: {
        type: 'boolean',
        description: '文件已存在时是否追加到末尾。**默认 false（整份覆盖）**——同一天再写一次通常是修订，追加会把整份内容叠成两份。',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      const options = readOptions()
      // 没有配置日报目录时不进入任何流程（取证/写盘都不做）：直接给出明确提示并终止。
      requireReportRoot(options)
      // 参数在校验层是「lossless-JSON」，类型上并不保证是 string（模型可能传数字）。
      // 所以取用前一律走 coerce，而不是直接 `.trim()`——否则一个数字参数就崩在
      // 工具内部，模型只看到一句难懂的异常。
      const rawDate = coerceArg(args.work_date).trim()
      const now = today()

      // 校验失败一律抛错：把错误当返回值回给模型，模型会当成「写成了」。
      if (rawDate.length > 0 && parseWorkDate(rawDate) === undefined) {
        throw new Error(`work_date 格式应为 yyyy-mm-dd 且日期真实存在，收到：${rawDate}`)
      }

      const workDate = rawDate.length > 0 ? parseWorkDate(rawDate)! : { date: now.date, month: now.month }
      const weekday = now.date === workDate.date ? now.weekday : ''

      const content = normalizeContent(coerceArg(args.content))

      // 无正文 = 纯取证，**不写任何文件**。这是注册进系统提示里"先取证"那一步的入口。
      if (content.length === 0) {
        const directory = await directoryBlock(options, workDate.date)
        const session = await sessionBlock(ctx, options, workDate.date)
        return renderEvidence(options, workDate, weekday, directory, session)
      }

      if (options.reportTemplate.length > 0) {
        const templateError = validateReportTemplate(options.reportTemplate)
        if (templateError !== undefined) {
          throw new Error(`自定义日报模板不合法：${templateError}（到 设置 → 日报 里修正）`)
        }
      }

      const { body, autoTitled } = ensureTitle(content, workDate.date)

      const lint: DailyLint = lintDailyContent(body, options.reportTemplate)
      if (lint.errors.length > 0) {
        throw new Error(
          '日报未写入：以下条目不符合「简短直观」强约束，请精简后重试\n' +
          lint.errors.map((item) => `- ${item}`).join('\n'),
        )
      }

      // 默认**覆盖**：同一天写第二遍是修订，追加会叠出重复的整份内容（实测踩过）。
      const append = args.append === true
      const outcome = writeReport(options.reportRoot, workDate, body, append)

      return renderReceipt(outcome, {
        workDate: workDate.date,
        weekday,
        autoTitled,
        itemCount: lint.itemCount,
        softs: softWarnings(body, options.itemSoftChars).slice(0, 5),
        // 已经在写今天的第二段时不必再列承继清单与 git 证据——那是写第一段前的取材。
        pending: '',
        git: '',
      })
    },
  }))

  if (options.includePromptGuidance) {
    ctx.systemPrompt.section({
      name: DAILY_REPORT_SECTION,
      order: DAILY_REPORT_SECTION_ORDER,
      // 自定义日报模板里会原样出现 {{date}} / {{items}} 这类占位符；
      // 不能让 systemPrompt 的变量插值把 {{previousDate}} 当成非法变量。
      interpolate: false,
      // 传函数而不是字符串：日期、reportRoot、来源开关都随每次组装取最新值。
      text: () => guidanceText(readOptions()),
    })
  }

  // host 的 volatile 配置对独立 CLI 不可见：把它镜像回 daily-report.config.json。
  // 独立脚本（定时任务 / 弹窗）每次由 Node 重新启动，读的就是这份文件。
  // 只有真正的 Loader 条目（有 fiber.entry）才需要镜像 —— 单测/冒烟的假上下文不写盘。
  const hasLoaderFiber = (ctx as unknown as { fiber?: { entry?: unknown } }).fiber?.entry !== undefined
  if (hasLoaderFiber) {
    try {
      mirrorSharedSettings(options)
    } catch (error) {
      console.warn(`[daily-report] 同步本地配置失败：${error instanceof Error ? error.message : String(error)}`)
    }
    ;(ctx.on as unknown as (name: string, listener: () => void) => () => void)('loader/volatile-update', () => {
      try {
        const next = readOptions()
        if (mirrorSharedSettings(next)) {
          console.log('[daily-report] 配置已更新，并同步给独立 CLI')
        }
      } catch (error) {
        console.warn(`[daily-report] 配置变更后同步失败：${error instanceof Error ? error.message : String(error)}`)
      }
    })
  }

  ctx.effect(() => {
    console.log(
      `[daily-report] loaded (root: ${options.reportRoot || '(未配置日报目录)'}, soft: ${options.itemSoftChars} 字,` +
      ` pending hint: ${options.inlinePendingItems ? 'on' : 'off'},` +
      ` git evidence: ${options.includeGitEvidence ? 'on' : 'off'},` +
      ` directory evidence: ${options.includeDirectoryEvidence ? `on (${directoryDirList(options).join(', ') || '未选择目录'})` : 'off'},` +
      ` session evidence: ${options.includeSessionEvidence ? `on (${options.sessionWorkspaceIds.length} 个工作区)` : 'off'},` +
      ` prompt guidance: ${options.includePromptGuidance ? 'on' : 'off'})`,
    )
    return () => {
      // 纯 fs 写入 + 注册式提示段，无常驻资源需要释放。
    }
  }, 'daily-report: startup log')
}
