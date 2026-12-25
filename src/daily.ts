/**
 * 日报的纯逻辑层：路径推导、格式校验、内容整形、落盘——全部不依赖 cordis。
 *
 * 这样拆开是为了让 `lib/index.js` 的具名导出能被冒烟脚本直接断言，
 * 不必为了测一条正则去起一个插件上下文（见 test/index.test.ts）。
 *
 * 几个设计要点：
 *
 *   1. **根目录必须配置**：用 `config.reportRoot`（可在设置页选/填）；
 *      没有默认值，空目录由工具/CLI 提示并终止，不读写任何文件。
 *   2. **标题行必补**：只在正文自身没有标题行时补一行 `{日期}（今日待办）` 打头，
 *      保证每个新增块都能自证它属于哪一段。
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { closeSync, openSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LlmOptions } from './config.js'

/** 临时文件名计数器：同一进程内多次调用不能撞名。 */
let tempCounter = 0

/** 标题行格式：`yyyy-mm-dd（标签）`，如 `2026-09-08（今日待办）`。 */
export const TITLE_RE = /^\d{4}-\d{2}-\d{2}\s*[（(][^)）]*[)）]\s*$/

/** 严格日期格式。 */
export const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** 条目行：以「序号.」或「序号、」开头。 */
export const ITEM_RE = /^\d+\s*[.、]/

/** 单条整行硬上限（超过直接拒绝，防止粘贴长文/堆栈）。 */
export const ITEM_MAX_CHARS = 120

/** 单条建议上限（超过仍写入，但返回精简提示）。 */
export const ITEM_SOFT_CHARS = 60

/**
 * 技术过程细节黑名单：命中即拒绝，这些内容应放方案/执行结果文件。
 *
 * 放宽任何一条都会让「简短直观」约束在执行面失效。
 */
export const ITEM_FORBIDDEN: readonly { re: RegExp; label: string }[] = [
  { re: /undefined array key/i, label: 'PHP 报错原文' },
  { re: /stack trace|#\d+\s+\//i, label: '异常堆栈' },
  { re: /\.php[(:]|\.php$/i, label: '源码文件路径' },
  { re: /[A-Za-z]:\\|\/www\/|\/app\//, label: '绝对路径' },
  { re: /var_dump|print_r|trace:/i, label: '调试语句/trace' },
  { re: /\b(feat|fix|hotfix|chore|feature)[-_/]/i, label: '分支名/提交前缀' },
]

/** 单个日期时间的展示字段。 */
export interface DateParts {
  /** `yyyy-mm-dd`。 */
  date: string
  /** `yyyy-mm`，用于目录名。 */
  month: string
  /** 中文星期，如 `周一`。 */
  weekday: string
}

/** 日报正文的校验结果。 */
export interface DailyLint {
  /** 拒绝写入的问题（任一存在即不落盘）。 */
  errors: string[]
  /** 仅提示精简的问题。 */
  softs: string[]
  /** 合规条目数。 */
  itemCount: number
  /** 正文里标题行的数量。 */
  titleCount: number
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const

const pad2 = (value: number): string => String(value).padStart(2, '0')

/**
 * 把 Date 拆成日报用的展示字段。
 *
 * 用**本地时间**的 getFullYear/getMonth/getDate，不走 toISOString：
 * 后者按 UTC 切日，东八区在 08:00 之前会把日期算成前一天。
 * @param at - 时间点。
 * @returns 日期、月份与中文星期。
 */
export function dateParts(at: Date): DateParts {
  return {
    date: `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}`,
    month: `${at.getFullYear()}-${pad2(at.getMonth() + 1)}`,
    weekday: WEEKDAYS[at.getDay()]!,
  }
}

/**
 * 今天的日期。
 * @param now - 可注入的当前时间，便于测试。
 * @returns 今日的展示字段。
 */
export function today(now: Date = new Date()): DateParts {
  return dateParts(now)
}

/**
 * 校验 `work_date` 是不是一个真实存在的日期。
 *
 * 只测正则会把 `2026-13-45` 当合法值放过去，于是静默建出一个假目录。
 * 这里额外回代 Date 的三个字段做一次往返比对。
 * @param value - 待校验的日期串。
 * @returns 合法返回 `yyyy-mm`，否则 undefined。
 */
export function parseWorkDate(value: string): { date: string; month: string } | undefined {
  const matched = DATE_RE.exec(value.trim())
  if (!matched) return undefined

  const year = Number(matched[1])
  const month = Number(matched[2])
  const day = Number(matched[3])
  const probe = new Date(year, month - 1, day)
  if (
    probe.getFullYear() !== year
    || probe.getMonth() !== month - 1
    || probe.getDate() !== day
  ) {
    return undefined
  }

  return { date: value.trim(), month: `${matched[1]}-${matched[2]}` }
}

/**
 * 日报文件路径：`{reportRoot}\{yyyy-mm}\{yyyy-mm-dd}-日报.txt`。
 * @param reportRoot - 日报根目录。
 * @param workDate - 已规范化的日期。
 * @returns 目录与文件路径。
 */
export function reportPaths(
  reportRoot: string,
  workDate: { date: string; month: string },
): { dir: string; file: string } {
  const dir = join(reportRoot, workDate.month)
  return { dir, file: join(dir, `${workDate.date}-日报.txt`) }
}

/**
 * 归一化正文：统一换行、剥首尾空白、把连续空行压成一个。
 * @param content - 模型传入的原始正文。
 * @returns 归一化后的正文。
 */
export function normalizeContent(content: string): string {
  return content.replace(/\r\n/g, '\n').trim().replace(/\n{3,}/g, '\n\n')
}

/**
 * 日报「简短直观」硬校验：返回 errors（拒绝写入）与 softs（仅提示）。
 * @param content - 已归一化的正文（可含标题行）。
 * @param template - 自定义日报模板；给出时放行模板里的普通文字行（如自定义小标题）。
 * @returns 校验结果，绝不抛异常。
 */
export function lintDailyContent(content: string, template = ''): DailyLint {
  const errors: string[] = []
  const softs: string[] = []
  let itemIndex = 0
  let titleCount = 0
  const templateMatchers = templateLineMatchers(template)

  content.split('\n').forEach((raw, i) => {
    const line = raw.trim()
    if (!line) return
    if (TITLE_RE.test(line)) {
      titleCount += 1
      return
    }
    if (templateMatchers.some((matcher) => matcher.test(line))) return
    if (!ITEM_RE.test(line)) {
      errors.push(`第 ${i + 1} 行不是合规条目（需以「序号.」开头）：${line.slice(0, 20)}…`)
      return
    }

    itemIndex += 1
    if (line.length > ITEM_MAX_CHARS) {
      errors.push(`条目 ${itemIndex} 共 ${line.length} 字，超过硬上限 ${ITEM_MAX_CHARS} 字，请精简`)
    }
    for (const rule of ITEM_FORBIDDEN) {
      if (rule.re.test(line)) {
        errors.push(`条目 ${itemIndex} 含${rule.label}，请移除（细节放方案/执行结果文件）`)
      }
    }
    if (line.length > ITEM_SOFT_CHARS) {
      softs.push(`条目 ${itemIndex} 共 ${line.length} 字（建议 ≤ ${ITEM_SOFT_CHARS} 字）`)
    }
  })

  return { errors, softs, itemCount: itemIndex, titleCount }
}

/** 自定义日报模板可用的占位符。 */
export const REPORT_TEMPLATE_PLACEHOLDERS = [
  'date', 'weekday', 'previousDate', 'previousItems', 'newItems', 'items',
] as const

const TEMPLATE_TOKEN_RE = /\{\{\s*([a-zA-Z][\w-]*)\s*\}\}/g
const TEMPLATE_BLOCK_LINE_RE = /^\{\{\s*(?:items|previousItems|newItems)\s*\}\}$/
const TEMPLATE_BLOCK_ANY_RE = /\{\{\s*(?:items|previousItems|newItems)\s*\}\}/

/**
 * 校验用户自定义的日报格式模板。
 *
 * 模板只约束「外壳」（标题、段落文字、顺序），条目行仍必须是
 * `序号.【模块】-【事项】-【进度%，备注】`。模板不能为空，且必须包含 `{{items}}`。
 * @param template - 设置页填的模板文本。
 * @returns 错误文本；合法时返回 undefined。
 */
export function validateReportTemplate(template: string): string | undefined {
  const text = template.replace(/\r\n/g, '\n').trim()
  if (text.length === 0) return '模板不能为空；必须包含 {{items}} 占位符'

  const names = new Set<string>()
  for (const match of text.matchAll(TEMPLATE_TOKEN_RE)) names.add(match[1] ?? '')
  const allowed = new Set<string>(REPORT_TEMPLATE_PLACEHOLDERS)
  const unknown = [...names].filter((name) => !allowed.has(name))
  if (unknown.length > 0) {
    return `未知占位符：${unknown.map((name) => `{{${name}}}`).join('、')}`
  }
  if (!names.has('items')) return '模板必须包含 {{items}} 占位符'

  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (TEMPLATE_BLOCK_ANY_RE.test(trimmed) && !TEMPLATE_BLOCK_LINE_RE.test(trimmed)) {
      return '{{items}} / {{previousItems}} / {{newItems}} 必须各自单独占一行'
    }
  }

  // 第一行必须仍是可识别的日期标题，确保 ensureTitle / 分段解析能工作。
  const sample = text
    .replace(/\{\{\s*date\s*\}\}/g, '2026-01-01')
    .replace(/\{\{\s*previousDate\s*\}\}/g, '2025-12-31')
    .replace(/\{\{\s*weekday\s*\}\}/g, '周四')
  const firstLine = sample.split('\n').map((line) => line.trim()).find((line) => line.length > 0) ?? ''
  if (!TITLE_RE.test(firstLine)) {
    return '模板第一行必须是日期标题，例如 {{date}}（今日待办）'
  }
  return undefined
}

/**
 * 把模板里的占位符换成示例值，用于设置页的即时预览。
 * @param template - 模板文本。
 * @returns 填好示例的文本。
 */
export function renderTemplateSample(template: string): string {
  return template.replace(/\r\n/g, '\n')
    .replace(/\{\{\s*date\s*\}\}/g, '2026-08-18')
    .replace(/\{\{\s*previousDate\s*\}\}/g, '2026-08-17')
    .replace(/\{\{\s*weekday\s*\}\}/g, '周二')
    .replace(/\{\{\s*previousItems\s*\}\}/g, '1.【模块】-【未完成事项示例】-【60%，待验证】')
    .replace(/\{\{\s*newItems\s*\}\}/g, '2.【模块】-【今日新增事项示例】-【100%，已提交】')
    .replace(/\{\{\s*items\s*\}\}/g, '1.【模块】-【示例事项】-【100%，已提交】')
}

/** 把模板的普通文本行转成正则，供 lint 放行自定义标题/说明行。 */
function templateLineMatchers(template: string): RegExp[] {
  const text = template.replace(/\r\n/g, '\n').trim()
  if (text.length === 0) return []
  const matchers: RegExp[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line.length === 0 || TEMPLATE_BLOCK_LINE_RE.test(line)) continue
    const pattern = line
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\{\{\s*(?:date|previousDate)\s*\}\}/g, '\\d{4}-\\d{2}-\\d{2}')
      .replace(/\{\{\s*weekday\s*\}\}/g, '(?:周|星期)[一二三四五六日天]')
      .replace(/\{\{\s*[a-zA-Z][\w-]*\s*\}\}/g, '.*')
    try {
      matchers.push(new RegExp(`^${pattern}$`))
    } catch {
      // 非法正则不会让整份校验炸掉；这一行只是不放行。
    }
  }
  return matchers
}

/**
 * 给正文补标题，保证每个写入块都能自证属于哪一段。
 *
 * 正文自带标题行时**原样保留**（模型可能一次给「昨日进度」+「今日待办」两段）；
 * 否则补一行 `{workDate}（今日待办）` 打头——注意补的是**目标日期自己那段**，
 * 不是已有文件的最后一段，否则追加块会挂错段标题。
 * @param content - 已归一化的正文。
 * @param workDate - 目标日期。
 * @returns 标题与补齐后的正文。
 */
export function ensureTitle(
  content: string,
  workDate: string,
): { body: string; autoTitled: boolean } {
  const firstLine = content.split('\n', 1)[0]?.trim() ?? ''
  if (TITLE_RE.test(firstLine)) return { body: content, autoTitled: false }
  return { body: `${workDate}（${DEFAULT_SEGMENT_LABEL}）\n${content}`, autoTitled: true }
}

/**
 * 读取已有日报的末尾，用于「承继」判断。
 * @param file - 日报文件路径。
 * @returns 文件存在且可读时返回末尾片段，否则 undefined。
 */
export function readReportTail(file: string): string | undefined {
  if (!existsSync(file)) return undefined
  try {
    const text = readFileSync(file, 'utf-8').replace(/\r\n/g, '\n').trimEnd()
    return text.length > 3_000 ? `…\n${text.slice(-3_000)}` : text
  } catch {
    // 读不到不影响写入：服务的是「帮模型判断承继」，不是必答项。
    return undefined
  }
}

/**
 * 取末尾最后一个标题行，作为追加块的段归属参考。
 * @param text - 已有文件内容（或它的末尾片段）。
 * @returns 标题行文本，找不到返回 undefined。
 */
export function lastTitleLine(text: string): string | undefined {
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!.trim()
    if (TITLE_RE.test(line)) return line
  }
  return undefined
}

/** 自动补标题时用的段标签。 */
const DEFAULT_SEGMENT_LABEL = '今日待办'

/**
 * 进度百分比的匹配式：同时认两种历史写法。
 *
 *   * `<40%>` / `<100% 已发布>`——工具描述里写的口径；
 *   * `【40%，需求有变，待定】` / `（100%）`——**实际在用的**写法
 *     （见 2026-09-24 起的日报，条目形如 `1.【订单】-【项目】-【40%，待定】`）。
 *
 * 只认尖括号会让实际日报一条都解析不出来，于是"承继"永远给空清单——
 * 这是最容易静默失效的地方，所以显式支持全角括号。
 */
const PERCENT_RE = /(?:<\s*|【\s*|（\s*|\()\s*(\d{1,3})\s*%/

/**
 * 备注里出现这些字样即视为「未完成」，即使进度写的是 100%。
 * 与工具描述里的口径一致。
 */
const UNFINISHED_MARK_RE = /待定|待开发|需求有变|待确认|暂停|阻塞|未开发|未开始|待排期/

/**
 * 判断一行条目是否**未完成**。
 * @param line - 已 trim 的条目行。
 * @returns 未完成返回 true；行不是条目时也返回 false。
 */
export function isPendingItem(line: string): boolean {
  if (!ITEM_RE.test(line)) return false

  const marked = UNFINISHED_MARK_RE.test(line)
  const matched = PERCENT_RE.exec(line)
  // 没有进度百分比：无法确认完成，按未完成处理（保守口径，宁可多带一条）。
  if (matched === null) return true

  return Number(matched[1]) < 100 || marked
}

/**
 * 从已有文件里挑出「未完成事项」，作为承继清单。
 *
 * 解析失败（读不到、没条目）返回空数组——这是**提示**，不该阻断写入。
 * @param text - 已有文件内容或末尾片段。
 * @returns 需承继的条目行原文。
 */
export function pendingItems(text: string): string[] {
  const result: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (isPendingItem(line)) result.push(line)
  }
  return result
}

/** 日报里的一个分段。 */
export interface ReportSection {
  /** 段标题行原文，如 `2026-09-30（今日待办）`。 */
  title: string
  /**
   * 标题行里的日期部分。
   *
   * 显式写成 `| undefined`（而不是 `date?: string`）：本仓库开启
   * `exactOptionalPropertyTypes`，可选属性**不允许**被赋 `undefined`，
   * 而标题行缺日期恰恰是合法情形（旧文件的手写标题）。
   */
  date: string | undefined
  /** 段内条目行原文（按出现顺序，未做筛选）。 */
  items: string[]
}

/**
 * 把日报正文按标题行切成若干段。
 *
 * 标题行之前的散条目归到首段（`title` 为空串），这样不规范的旧文件也能解析，
 * 而不是整份丢掉。
 * @param text - 日报全文。
 * @returns 分段列表。
 */
export function parseSections(text: string): ReportSection[] {
  const sections: ReportSection[] = []
  let current: ReportSection | undefined

  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue

    if (TITLE_RE.test(line)) {
      const section: ReportSection = { title: line, date: DATE_RE.exec(line)?.[0], items: [] }
      current = section
      sections.push(section)
      continue
    }

    if (ITEM_RE.test(line)) {
      let section = current
      if (section === undefined) {
        section = { title: '', date: undefined, items: [] }
        current = section
        sections.push(section)
      }
      section.items.push(line)
    }
  }

  return sections
}

/**
 * 取「最后一天」那一段（即 `{当日}（今日待办）`），用于推导次日承继。
 * @param text - 日报全文。
 * @returns 最后一段；无内容时返回 undefined。
 */
export function lastSection(text: string): ReportSection | undefined {
  const all = parseSections(text)
  return all.length > 0 ? all[all.length - 1] : undefined
}

/**
 * 构造次日条目草稿：把上一份未完成的条目原样带过来，行号重新编号。
 *
 * 为什么重新编号：原条目可能从 `4.` 开始（昨日已完成的不再重复），
 * 直接照抄会得到 `4.` 打头的清单，人工还得手工改号。
 * @param items - 未完成条目原文（可含任意行号）。
 * @param startIndex - 起始序号，默认 1。
 * @returns 重新编号后的条目行。
 */
export function draftNextItems(items: readonly string[], startIndex = 1): string[] {
  return items.map((line, index) => line.replace(/^\d+\s*[.、]/, `${startIndex + index}.`))
}

/**
 * 生成「提交到平台」用的粘贴文本：两段原文，每条一个 `<p>`，尖括号转义。
 *
 * 这里只负责把**本地日报**转成可粘贴的 HTML 片段（每条一个 `<p>`，尖括号转义），
 * 平台报送本身不经过本插件。
 * @param text - 日报全文。
 * @returns 带段小标题的粘贴文本。
 */
export function submissionText(text: string): string {
  const escape = (line: string): string => line.replaceAll('<', '&lt;').replaceAll('>', '&gt;')

  const sections = parseSections(text)
  if (sections.length === 0) return ''

  const last = sections[sections.length - 1]!
  const previous = sections.length > 1 ? sections[sections.length - 2] : undefined

  const block = (section: ReportSection | undefined, label: string): string => {
    if (section === undefined) return `${label}：（无内容）`
    const lines = [section.title, ...section.items].filter((line) => line.length > 0)
    return [`${label}：`, ...lines.map((line) => `<p>${escape(line)}</p>`)].join('\n')
  }

  return [
    block(previous, 'keyItems（昨日进度）'),
    '',
    block(last, 'todayFocus（今日待办）'),
    '',
    'risksAndHelp：（空）',
  ].join('\n')
}

/**
 * 按给定的字数上限生成「建议精简」提示。
 *
 * 为什么不直接用 `lintDailyContent` 的 softs：那个函数不接收配置，建议上限
 * 在那里是常量。字数建议是唯一开放配置的项，所以这里用生效配置重算一遍；
 * 硬上限与黑名单仍以 `lintDailyContent` 的判定为准（不可配置）。
 * @param body - 已补标题的正文。
 * @param itemSoftChars - 生效的建议上限。
 * @returns 提示列表；等于常量上限时直接复用 lint 的结果。
 */
export function softWarnings(body: string, itemSoftChars: number): string[] {
  if (itemSoftChars === ITEM_SOFT_CHARS) return lintDailyContent(body).softs

  const result: string[] = []
  let itemIndex = 0
  for (const raw of body.split('\n')) {
    const line = raw.trim()
    if (!line || TITLE_RE.test(line) || !ITEM_RE.test(line)) continue
    itemIndex += 1
    if (line.length > itemSoftChars) {
      result.push(`条目 ${itemIndex} 共 ${line.length} 字（建议 ≤ ${itemSoftChars} 字）`)
    }
  }
  return result
}

/** 一次写入的物理结果。 */
export interface WriteOutcome {  /** 目标文件绝对路径。 */
  file: string
  /** 归属目录 `yyyy-mm`。 */
  month: string
  /** 写入前文件是否已存在。 */
  existed: boolean
  /** 是否走了追加。 */
  appended: boolean
  /** 写入后文件的字符数。 */
  chars: number
}

/**
 * 把正文落盘。
 *
 * 只在**已经决定要写**之后调用：任何校验都应在调用方完成。
 * @param reportRoot - 日报根目录。
 * @param workDate - 已规范化的日期。
 * @param body - 已补标题的正文。
 * @param append - 文件已存在时是否追加（默认 true）。
 * @returns 写入结果。
 */
export function writeReport(
  reportRoot: string,
  workDate: { date: string; month: string },
  body: string,
  append: boolean,
): WriteOutcome {
  const { dir, file } = reportPaths(reportRoot, workDate)
  mkdirSync(dir, { recursive: true })

  const existed = existsSync(file)
  const appended = existed && append
  if (appended) {
    appendFileSync(file, `\n${body}\n`, 'utf-8')
  } else {
    writeFileSync(file, `${body}\n`, 'utf-8')
  }

  return { file, month: workDate.month, existed, appended, chars: statSync(file).size }
}

/** 一次 git 提交（日报的"当天到底动了什么"证据）。 */
export interface CommitInfo {
  /** 短 hash。 */
  hash: string
  /** 提交时间 `HH:mm`。 */
  time: string
  /** 作者名。 */
  author: string
  /** 提交标题（`feat(scope): 说明` 这类）。 */
  subject: string
  /** 改动文件数。 */
  files: number
  /** 改动最集中的前几个目录（`app/core` 这种两段式，不含文件名）。 */
  dirs: string[]
}

/** 给定日期的 git 证据。 */
export interface GitEvidence {
  /** 查询的仓库目录。 */
  repo: string
  /** 查询的日期。 */
  date: string
  /** 是否成功取到（仓库不存在 / 未安装 git / 超时都会是 false）。 */
  ok: boolean
  /** 失败原因（`ok=false` 时给出，供提示与排查）。 */
  reason: string | undefined
  /** 当天提交总数（可能大于 `commits.length`，见 truncated）。 */
  total: number
  /** 是否因上限被截断。 */
  truncated: boolean
  /** 提交明细（已按时间倒序）。 */
  commits: CommitInfo[]
  /** 实际生效的作者过滤条件；未过滤时为 undefined。 */
  author: string | undefined
  /** 是否按作者过滤过（false 表示这是全仓库当天的提交，含他人）。 */
  filteredByAuthor: boolean
  /** 工作区未提交的改动文件数（`git status --short` 行数）。 */
  dirtyFiles: number
  /** 面向模型的整段文本；`ok=false` 或当天无提交时为空串。 */
  text: string
}

/** 取 git 证据的选项。 */
export interface GitOptions {
  /** 仓库目录；空串/未设置时按 `reportRoot` 反推（见 `resolveGitRepo`）。 */
  repo?: string | undefined
  /**
   * 提交作者过滤（邮箱或姓名）。个人日报只该归纳**自己**的提交；
   * 留空表示不过滤（`git config` 里也取不到时才这样）。
   */
  author?: string | undefined
  /** 最多列出多少条提交。 */
  maxCommits?: number | undefined
  /** 命令超时（毫秒）。 */
  timeoutMs?: number | undefined
}

/**
 * 从日报根目录反推默认的 git 仓库。
 *
 * 从日报根目录往上的两级通常就是工作区（仓库根）。
 * @param reportRoot - 日报根目录。
 * @returns 候选仓库目录（不保证存在）。
 */
export function resolveGitRepo(reportRoot: string): string {
  return join(reportRoot, '..', '..')
}

/**
 * 跑一条 git 命令并把 stdout 读回来。
 *
 * 为什么用**临时文件 + 文件描述符**而不是 `execFileSync` 的管道：
 * 本机沙箱禁止以管道 stdio 起子进程（实测 `spawnSync git EPERM`，这是 DSH
 * 沙箱的既定边界，不是 git 的问题）。把子进程的 stdout 直接接到一个临时文件的
 * 文件描述符上，就不需要命名管道，在 workspace-write 下可正常工作。
 *
 * 不用 shell 拼接命令：`execFileSync` 传参数数组，仓库路径里带空格或 `&`
 * 也不会被解释成命令分隔符。
 * @param repo - 仓库目录。
 * @param args - git 子命令与参数。
 * @param timeoutMs - 超时。
 * @returns stdout 文本。
 */
function runGit(repo: string, args: readonly string[], timeoutMs: number): string {
  const temp = join(tmpdir(), `daily-report-git-${process.pid}-${(tempCounter += 1)}.out`)
  let fd: number | undefined

  try {
    fd = openSync(temp, 'w+')
    execFileSync('git', ['-C', repo, ...args], {
      timeout: timeoutMs,
      windowsHide: true,
      stdio: ['ignore', fd, 'ignore'],
    })
    return readFileSync(temp, 'utf-8')
  } catch (error) {
    // 超时/非仓库/未安装 git 都落在这里；由调用方决定怎么降级。
    throw error instanceof Error ? error : new Error(String(error))
  } finally {
    if (fd !== undefined) closeSync(fd)
    rmSync(temp, { force: true })
  }
}

/**
 * 从 `--name-only` 的输出里归纳出「改动最集中的目录」。
 *
 * 只保留两段目录（`app/core/setting/x.php` → `app/core`）：一段太宽（全是 `app`），
 * 三段以上又接近文件路径本身，而文件路径是日报明确禁止出现的内容。
 * @param files - 相对仓库根的文件路径。
 * @returns 按出现次数倒序的目录名，最多 3 个。
 */
export function topDirs(files: readonly string[]): string[] {
  const counter = new Map<string, number>()
  for (const file of files) {
    const parts = file.split('/')
    if (parts.length < 2) continue
    const dir = parts.slice(0, 2).join('/')
    counter.set(dir, (counter.get(dir) ?? 0) + 1)
  }

  return [...counter.entries()]
    .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([dir]) => dir)
}

/**
 * 取某一天的 git 提交，作为日报的"证据"。
 *
 * 为什么是证据而不是内容：提交标题天然是技术语言（分支、scope、文件名），
 * 而日报正文禁止技术过程细节。这里给出**可核对的当天改动清单**，由模型（或人）
 * 归纳成「模块 + 做了什么 + 结果」，原始提交文本不直接进正文。
 *
 * 日期边界用**作者本地日期**（`--since/--until` 按 `%ad` 过滤），因为日报是按
 * 人的工作日划分的，不是按 UTC。
 * @param reportRoot - 日报根目录（用于反推默认仓库）。
 * @param date - 目标日期 `yyyy-mm-dd`。
 * @param options - 仓库与上限。
 * @returns git 证据；任何失败都收敛成 `ok=false`，绝不抛异常。
 */
export function gitEvidence(reportRoot: string, date: string, options: GitOptions = {}): GitEvidence {
  const repo = (options.repo?.trim() ?? '') || resolveGitRepo(reportRoot)
  const maxCommits = Math.max(1, options.maxCommits ?? 40)
  const timeoutMs = options.timeoutMs ?? 15_000

  const empty: GitEvidence = {
    repo,
    date,
    ok: false,
    reason: undefined,
    total: 0,
    truncated: false,
    commits: [],
    author: undefined,
    filteredByAuthor: false,
    dirtyFiles: 0,
    text: '',
  }

  if (DATE_RE.exec(date) === null) {
    return { ...empty, reason: `日期格式非法：${date}` }
  }
  if (!existsSync(join(repo, '.git'))) {
    // `.git` 也可能是文件（submodule / worktree），所以这里只当"快速排除"，
    // 真正的判定交给 git 自己——命令失败会走 catch。
    return { ...empty, reason: `不是 git 仓库（找不到 ${join(repo, '.git')}）` }
  }

  // 作者过滤：个人日报只归纳自己的提交。显式配置优先，否则读仓库的 user.email。
  const author = resolveGitAuthor(repo, options.author, timeoutMs)
  const range = [`--since=${date} 00:00:00`, `--until=${date} 23:59:59`]
  const authorArg = author === undefined ? [] : [`--author=${author}`]

  /** 一次调用取「元数据 + 文件」，共用同一套 range/author 参数，保证两边顺序一致。 */
  const runLog = (extra: readonly string[]): string => runGit(repo, ['log', ...range, ...authorArg, ...extra], timeoutMs)

  // 为什么拆成两次 git 调用（而不是一次 `--pretty + --name-only`）：
  // `%s` 在 PR 合并提交上很长，git 会把标题**折行**输出，折出来的续行既不是
  // `@@` 头也不是真正的文件路径——一次调用时无法可靠区分，实测会把续行当成
  // 文件路径算进改动清单（"1 个文件"里混进半句标题）。
  // 分成「只取元数据」和「只取文件清单」两次，文件清单里就只剩文件路径。
  let metaRaw: string
  let filesRaw: string
  let authorUsed = author
  let filtered = author !== undefined
  try {
    metaRaw = runLog(['--date=format:%H:%M', '--pretty=format:@@%h|%ad|%an|%s'])
    filesRaw = runLog(['--name-only', '--pretty=format:@@%h'])
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ...empty, reason: `git log 执行失败：${message.split('\n')[0]}` }
  }

  // 带作者过滤时可能一条都没有（例如当天只在别人的分支上干活、或邮箱不匹配）。
  // 这时退一步取"当天全部提交"，并把过滤条件标出来——报"当天无提交"会让用户
  // 以为白干一天，比给多更糟。
  if (filtered && metaRaw.trim().length === 0) {
    try {
      metaRaw = runGit(repo, ['log', ...range, '--date=format:%H:%M', '--pretty=format:@@%h|%ad|%an|%s'], timeoutMs)
      filesRaw = runGit(repo, ['log', ...range, '--name-only', '--pretty=format:@@%h'], timeoutMs)
      authorUsed = undefined
      filtered = false
    } catch {
      // 退一步失败就保持空结果，按"当天无提交"处理。
    }
  }

  // 文件清单按 hash 建索引：形如 `@@<hash>` 的头 + 紧随的文件行。
  const filesByHash = indexFilesByCommit(filesRaw)

  const parsed: { commit: CommitInfo; files: string[] }[] = []
  for (const line of metaRaw.split('\n')) {
    if (!line.startsWith('@@')) continue

    const [hash, time, authorName, ...subjectParts] = line.slice(2).split('|')
    const commitHash = hash ?? ''
    parsed.push({
      commit: {
        hash: commitHash,
        time: time ?? '',
        author: authorName ?? '',
        subject: flattenSubject(subjectParts.join('|')),
        files: 0,
        dirs: [],
      },
      files: filesByHash.get(commitHash) ?? [],
    })
  }

  // 文件行读完后一次性回填计数与目录归纳。
  for (const entry of parsed) {
    entry.commit.files = entry.files.length
    entry.commit.dirs = topDirs(entry.files)
  }

  const commits = parsed.map((entry) => entry.commit)
  const truncated = commits.length > maxCommits
  const shown = truncated ? commits.slice(0, maxCommits) : commits

  let dirtyFiles = 0
  try {
    const status = runGit(repo, ['status', '--short'], timeoutMs)
    dirtyFiles = status.split('\n').filter((line) => line.trim().length > 0).length
  } catch {
    // 工作区状态只是补充信息，取不到就算了。
    dirtyFiles = 0
  }

  const evidence: GitEvidence = {
    repo,
    date,
    ok: true,
    reason: undefined,
    total: commits.length,
    truncated,
    commits: shown,
    author: authorUsed,
    filteredByAuthor: filtered,
    dirtyFiles,
    text: '',
  }

  evidence.text = renderGitEvidence(evidence)
  return evidence
}

/**
 * 解析 git 证据要用的作者过滤条件。
 *
 * 优先用显式配置；否则读仓库的 `user.email`（个人日报该归纳自己的提交）。
 * 两者都拿不到就返回 undefined（不过滤），而不是猜一个。
 * @param repo - 仓库目录。
 * @param explicit - 配置里给的作者。
 * @param timeoutMs - 超时。
 * @returns 作者过滤串，或 undefined。
 */
export function resolveGitAuthor(
  repo: string,
  explicit: string | undefined,
  timeoutMs: number,
): string | undefined {
  const configured = explicit?.trim() ?? ''
  if (configured.length > 0) return configured

  try {
    const email = runGit(repo, ['config', 'user.email'], timeoutMs).trim()
    return email.length > 0 ? email : undefined
  } catch {
    // 没配 user.email 就不过滤——宁可比对宽一点，也不要静默丢掉当天的提交。
    return undefined
  }
}

/**
 * 生效的 git 仓库列表：新数组优先，其次旧单值，最后按 reportRoot 反推。
 * @param options - 含 gitRepos / gitRepo / reportRoot 的配置。
 * @returns 仓库目录列表（去空、去重）；至少返回一个候选（可能不存在）。
 */
export function gitReposOf(options: {
  reportRoot: string
  gitRepos?: readonly string[] | undefined
  gitRepo?: string | undefined
}): string[] {
  const list = (options.gitRepos ?? []).map((repo) => repo.trim()).filter((repo) => repo.length > 0)
  if (list.length > 0) return [...new Set(list)]
  const legacy = (options.gitRepo ?? '').trim()
  if (legacy.length > 0) return [legacy]
  return [resolveGitRepo(options.reportRoot)]
}

/** 多个仓库的 git 证据选项。 */
export interface GitMultiOptions {
  repos: readonly string[]
  author?: string | undefined
  maxCommits?: number | undefined
  timeoutMs?: number | undefined
}

/**
 * 对多个仓库分别取当天的 git 证据；一个仓库失败不影响其它仓库。
 * @param reportRoot - 日报根目录（仅用于兜底反推，不在这里用）。
 * @param date - 目标日期。
 * @param options - 仓库列表与过滤参数。
 * @returns 每个仓库一条证据（失败的仓库 ok:false）。
 */
export function collectGitEvidences(reportRoot: string, date: string, options: GitMultiOptions): GitEvidence[] {
  const repos = options.repos.length > 0 ? [...options.repos] : [resolveGitRepo(reportRoot)]
  return repos.map((repo) => gitEvidence(reportRoot, date, {
    repo,
    author: options.author,
    maxCommits: options.maxCommits,
    timeoutMs: options.timeoutMs,
  }))
}

/**
 * 把多个仓库的 git 证据文本拼成一段（空文本会被跳过）。
 * @param evidences - {@link collectGitEvidences} 的结果。
 * @returns 拼接后的文本。
 */
export function renderGitEvidences(evidences: readonly GitEvidence[]): string {
  return evidences.map((evidence) => evidence.text).filter((text) => text.length > 0).join('\n\n')
}

/**
 * 把可能跨行的提交标题压成一行。
 *
 * 为什么需要：`%s` 在 PR 合并提交上会很长，`git log` 会把它**折行**输出，
 * 折出来的后续行既不是 `@@` 头也不是文件路径，会被当成文件路径算进改动清单。
 * 这里把折行拼回去，并把连续空白压成单空格。
 * @param subject - 原始标题（可能含换行）。
 * @param maxChars - 超过就截断并加省略号。
 * @returns 单行标题。
 */
export function flattenSubject(subject: string, maxChars = 120): string {
  const flat = subject.replace(/\s+/g, ' ').trim()
  return flat.length > maxChars ? `${flat.slice(0, maxChars)}…` : flat
}

/**
 * 把 `git log --name-only --pretty=format:@@%h` 的输出索引成「hash → 文件列表」。
 * @param raw - 该命令的原始输出。
 * @returns 索引；同一 hash 多次出现时后者覆盖前者（正常不会发生）。
 */
export function indexFilesByCommit(raw: string): Map<string, string[]> {
  const index = new Map<string, string[]>()
  let current: string[] | undefined

  for (const line of raw.split('\n')) {
    if (line.startsWith('@@')) {
      const hash = line.slice(2).trim()
      current = []
      index.set(hash, current)
      continue
    }

    const file = line.trim()
    if (file.length > 0) current?.push(file)
  }

  return index
}

/**
 * 求某个日期之前最近的工作日。
 *
 * 日报的"昨天"是**上一个工作日**：周一写日报时上一段应是上周五而不是周日。
 * （只跳周末，不含法定节假日——本机没有节假日表。）
 * @param date - 基准日期 `yyyy-mm-dd`。
 * @returns 上一个工作日；日期非法时返回空串。
 */
export function previousWorkdayOf(date: string): string {
  const matched = DATE_RE.exec(date)
  if (matched === null) return ''

  const probe = new Date(Number(matched[1]), Number(matched[2]) - 1, Number(matched[3]))
  do {
    probe.setDate(probe.getDate() - 1)
  } while (probe.getDay() === 0 || probe.getDay() === 6)

  return dateParts(probe).date
}

/**
 * 求某个日期之后最近的工作日。
 * @param date - 基准日期 `yyyy-mm-dd`。
 * @returns 下一个工作日；日期非法时原样返回。
 */
export function nextWorkdayOf(date: string): string {
  const matched = DATE_RE.exec(date)
  if (matched === null) return date

  const probe = new Date(Number(matched[1]), Number(matched[2]) - 1, Number(matched[3]))
  do {
    probe.setDate(probe.getDate() + 1)
  } while (probe.getDay() === 0 || probe.getDay() === 6)

  return dateParts(probe).date
}

/** 一次模型调用的结果。 */
export interface DraftResult {
  /** 生成好的 `{当日}（今日待办）` 段正文（标题行 + 条目行）。 */
  content: string
  /** 模型原始输出（排错用）。 */
  raw: string
  /** 模型给出的条目行（已去标题行、去代码围栏）。 */
  items: string[]
  /** 逐条校验；`errors` 非空表示模型没守规矩，但内容仍可用（由人改）。 */
  lint: DailyLint
  /** 耗时（毫秒）。 */
  durationMs: number
  /** token 用量（服务端返回时才有）。 */
  usage: { prompt: number | undefined; completion: number | undefined } | undefined
}

/**
 * 组装发给模型的「今日待办」生成提示。
 *
 * 几条刻意的约束（都是在真实日报上看出来的口径）：
 *   * **不给完整文件路径**，只给两段目录名——日报禁止技术细节；
 *   * 条目模板用本机在用的 `【模块】-【事项】-【进度%，备注】`，并附真实样例；
 *   * 明确要求"不作弊"：证据里没有的不要编；
 *   * 只输出条目行，标题行由调用方保证（模型擅自写标题会破坏两段式）。
 * @param input - 生成草稿所需的证据。
 * @returns 提示词文本。
 */
export function draftPrompt(input: {
  /** 目标日期。 */
  date: string
  /** 上一工作日。 */
  previousWorkday: string
  /** 上一份日报里未完成的条目（要被原样带入）。 */
  ownItems: readonly string[]
  /** git 证据文本（{@link renderGitEvidence} 的产物）。 */
  gitText: string
  /** 单条建议字数上限。 */
  itemSoftChars: number
  /** 证据来源仓库（写进提示里做语气参照说明）。 */
  repo: string
  /** 素材目录证据文本（`renderDirectoryEvidence` 的产物）；未启用时省略。 */
  directoryText?: string
  /** DSH 会话证据文本（`renderSessionEvidence` 的产物）；未启用时省略。 */
  sessionText?: string
  /** 日报格式模板；不传时沿用旧的「只输出条目行」提示。 */
  template?: string
}): string {
  const carried = input.ownItems.length > 0
    ? input.ownItems.map((line) => `  ${line}`).join('\n')
    : '  （上一份没有未完成事项）'

  return [
    input.template !== undefined && input.template.trim().length > 0
      ? `你是资深研发，帮我把「${input.date}」的工作按下面的日报格式模板汇总成日报。`
      : `你是资深研发，帮我把「${input.date}」的工作汇总成日报的「今日待办」段落。`,
    '',
    '【条目模板】`序号.【模块】-【事项】-【进度%，备注】`',
    '真实样例（照这个长度与颗粒度写）：',
    '  4.【报表】-【项目及时率明细·补立项标注】-【100%，接口与导出已加标注】',
    '  5.【项目】-【项目详情订单完结字段补充】-【100%，已合并上线】',
    '  8.【报表】-【及时率明细参考金额回溯排查】-【100%，结论：历史月取最新值属原逻辑缺陷；归属规则待定】',
    '  3.【报表】-【现金流预测类型1改造方案】-【70%，方案重构，适配回款记录关联发票业务，待开发】',
    '',
    '【硬性要求】',
    `1. 每条只写「模块 + 做了什么 + 结果」，除进度与必要备注外不超过 ${input.itemSoftChars} 字（超过 120 字会被系统拒绝）。`,
    '2. 进度必须是百分比数字并带 `%`。提交里能看出已完成/已上线的写 100%；',
    '   带「待验证/待提交/重刷中/待 prod 执行/方案已定稿」等字样的，写实际进度（如 70%、90%）并说明卡在哪。',
    '3. **严禁**出现：分支名、`feat/fix/chore` 前缀、scope 括号、文件路径与文件名、报错原文、',
    '   堆栈、类名/方法名、绝对路径。要把它们**翻译成业务语言**，例如：',
    '   `fix(现金流预测): 明细导出文件名按格子命名` → `【报表】-【现金流预测明细导出文件名按格子命名】-【100%，已提交】`。',
    '4. 同一件事的多个提交要**合并成一条**，不要一个提交一条。',
    '5. 只依据我给的证据，不要编造不存在的工作；证据里看不出进度的，给一个合理判断。',
    '6. 下面是**昨日未完成**、今天仍继续的事项，请原样带入（可更新进度，不要改写措辞）：',
    carried,
    '',
    ...(input.sessionText !== undefined && input.sessionText.length > 0
      ? ['', '【今日 DSH 会话（原文摘录，仅作归纳依据）】', input.sessionText]
      : []),
    `【今日 git 提交（来自 ${input.repo}，技术语言，仅作归纳依据）】`,
    input.gitText.length > 0 ? input.gitText : '（当天没有提交记录）',
    ...(input.directoryText !== undefined && input.directoryText.length > 0
      ? ['', '【今日素材目录（文本摘录 / 图片描述，仅作归纳依据）】', input.directoryText]
      : []),
    '',
    '【输出格式】',
    ...(input.template !== undefined && input.template.trim().length > 0
      ? [
          '严格按下面的【日报格式模板】输出完整正文：把 {{...}} 占位符替换成真实内容；',
          '条目仍必须遵守上面的硬性要求；不要输出额外解释或代码块。',
          '',
          '【日报格式模板】',
          input.template.trim(),
        ]
      : [
          '只输出条目行本身，编号从 1 开始连续；**不要输出标题行、不要任何解释、不要代码块**。',
          '先排上面那些原样承继的未完成项，再接今天新增的。',
        ]),
  ].join('\n')
}

/**
 * 清掉模型爱加的包装：代码围栏、标题行、列表符号、解释性前后缀。
 * @param text - 模型原始输出。
 * @returns 只含条目行的数组。
 */
export function parseDraftItems(text: string): string[] {
  const result: string[] = []

  for (const raw of text.split('\n')) {
    let line = raw.trim()
    if (line.length === 0) continue
    // ```json / ``` 之类的围栏
    if (line.startsWith('```')) continue
    // 模型偶尔会自己补标题行；标题由调用方保证，丢掉它避免出现两个段标题。
    if (TITLE_RE.test(line)) continue
    // 去列表符号：`- 1.【报表】…` / `* 1.…`
    line = line.replace(/^[-*•]\s+/, '')
    if (!ITEM_RE.test(line)) continue
    result.push(line)
  }

  return result
}

/**
 * 调大模型生成「今日待办」草稿。
 *
 * 走 OpenAI 兼容的 `/chat/completions`，用 Node 内置 fetch（**不引第三方 SDK**，
 * 与本插件的依赖策略一致）。
 * @param options - 生效配置里与草稿相关的两项。
 * @param input - 证据（见 {@link draftPrompt}）。
 * @returns 草稿结果；失败一律抛带可读原因的异常。
 */
export async function draftDailyReport(
  options: { llm: LlmOptions; itemSoftChars: number },
  input: {
    date: string
    previousWorkday: string
    ownItems: readonly string[]
    gitText: string
    repo: string
    /** 素材目录证据文本；未启用时省略。 */
    directoryText?: string
    /** DSH 会话证据文本；未启用时省略。 */
    sessionText?: string
    /** 日报格式模板；不传时沿用旧的「只输出条目行」提示。 */
    template?: string
  },
): Promise<DraftResult> {
  const { llm } = options
  if (llm.apiKey.length === 0) {
    throw new Error(
      '未配置大模型 API key：请在 daily-report.config.json 的 llm.apiKey 里填，' +
      '或设环境变量 DSH_DAILY_REPORT_API_KEY / DEEPSEEK_API_KEY。',
    )
  }

  const started = Date.now()
  const url = `${llm.baseUrl}/chat/completions`

  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${llm.apiKey}`,
      },
      body: JSON.stringify({
        model: llm.model,
        temperature: llm.temperature,
        max_tokens: llm.maxTokens,
        messages: [
          {
            role: 'system',
            content: input.template !== undefined && input.template.trim().length > 0
              ? '你是严谨的中文研发日报助手，只输出要求格式的日报正文，从不编造事实。'
              : '你是严谨的中文研发日报助手，只输出要求格式的条目行，从不编造事实。',
          },
          { role: 'user', content: draftPrompt({ ...input, itemSoftChars: options.itemSoftChars }) },
        ],
      }),
      signal: AbortSignal.timeout(llm.timeoutMs),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`调用大模型失败（${url}）：${message}`)
  }

  const bodyText = await response.text()
  if (!response.ok) {
    // 只截前 300 字：错误体可能回显请求片段，不必整段灌进上下文。
    throw new Error(`大模型返回 ${response.status}：${bodyText.slice(0, 300)}`)
  }

  let payload: {
    choices?: { message?: { content?: string } }[]
    usage?: { prompt_tokens?: number; completion_tokens?: number }
  }
  try {
    payload = JSON.parse(bodyText) as typeof payload
  } catch {
    throw new Error(`大模型返回的不是 JSON：${bodyText.slice(0, 200)}`)
  }

  const raw = payload.choices?.[0]?.message?.content ?? ''
  if (raw.trim().length === 0) throw new Error('大模型返回了空内容。')

  const template = input.template?.trim() ?? ''
  let content: string
  let items: string[]
  if (template.length > 0) {
    // 有模板时模型应当输出整份正文（含标题、段落文字与占位符替换结果）。
    // 去掉代码围栏，并从第一个标题行开始截取，避免模型前缀的客套话进正文。
    const fenced = raw
      .replace(/\r\n/g, '\n')
      .trim()
      .replace(/^```[^\n]*\n/, '')
      .replace(/\n```\s*$/, '')
      .trim()
    const lines = fenced.split('\n')
    const titleIndex = lines.findIndex((line) => TITLE_RE.test(line.trim()))
    const picked = titleIndex > 0 ? lines.slice(titleIndex).join('\n') : fenced
    content = ensureTitle(normalizeContent(picked), input.date).body
    items = parseDraftItems(content)
    if (items.length === 0) {
      throw new Error(`模型输出里没有可用条目行。原始输出：${raw.slice(0, 200)}`)
    }
  } else {
    items = parseDraftItems(raw)
    if (items.length === 0) {
      throw new Error(`模型输出里没有可用条目行。原始输出：${raw.slice(0, 200)}`)
    }

    // 无模板时标题行由调用方保证：模型只负责条目，两段式结构不会被它的自由发挥破坏。
    content = `${input.date}（今日待办）\n${items.join('\n')}`
  }

  const lint = template.length > 0 ? lintDailyContent(content, template) : lintDailyContent(content)

  return {
    content,
    raw,
    items,
    lint,
    durationMs: Date.now() - started,
    usage: payload.usage === undefined
      ? undefined
      : { prompt: payload.usage.prompt_tokens, completion: payload.usage.completion_tokens },
  }
}
/**
 * 把 git 证据渲染成面向模型的文本。
 *
 * 文本里刻意**不给完整文件路径**（只给两段目录）：日报禁止技术细节，
 * 但"改了哪个模块"恰恰是归纳条目最需要的信号。
 * @param evidence - git 证据。
 * @returns 文本块；无提交时返回空串。
 */
export function renderGitEvidence(evidence: GitEvidence): string {
  if (!evidence.ok || evidence.commits.length === 0) return ''

  const lines = evidence.commits.map((commit) => {
    const dirs = commit.dirs.length > 0 ? `｜改动：${commit.dirs.join('、')}` : ''
    return `- ${commit.time} ${commit.subject}（${commit.files} 个文件${dirs}）`
  })

  const scope = evidence.filteredByAuthor
    ? `（仅 ${evidence.author}）`
    : '（**含他人提交**，归纳时只挑自己参与的）'

  return [
    `🛠 git 证据：${evidence.repo} 在 ${evidence.date} 共 ${evidence.total} 次提交${scope}` +
    `${evidence.truncated ? `，仅列出最近 ${evidence.commits.length} 条` : ''}` +
    `${evidence.dirtyFiles > 0 ? `，另有 ${evidence.dirtyFiles} 个文件未提交` : ''}`,
    ...lines,
    '（以上是技术语言，仅作归纳依据：**不要把分支名/scope/文件路径写进日报**，' +
    '要转成「模块 + 做了什么 + 结果」。未提交的改动若属于当天工作，也应计入。）',
  ].join('\n')
}

/**
 * 供弹窗读取的「今日日报现状」。
 *
 * 弹窗（Python/PowerShell 壳）**不自己解析日报**——格式规则只有这一份实现，
 * 壳只把这里的结果渲染成表单，避免两套判定打架。
 */
export interface ReportOutline {
  /** 目标日期 `yyyy-mm-dd`。 */
  date: string
  /** 中文星期。 */
  weekday: string
  /** 目标文件绝对路径。 */
  file: string
  /** 目标文件是否已存在（决定写入是按段替换还是新建）。 */
  exists: boolean
  /** 已有文件全文；不存在时为空串。 */
  existing: string
  /** 上一份日报的路径（用于展示「承继自哪天」）。 */
  previousFile: string | undefined
  /** 上一份日报的「最后一段」标题行。 */
  previousTitle: string | undefined
  /** 上一份日报的未完成条目原文（未重新编号）。 */
  candidates: string[]
  /** 已重新编号的次日草稿条目，可直接作为弹窗预填值。 */
  draftItems: string[]
  /** 当天的 git 证据；未启用或非 git 仓库时为 undefined。 */
  git: GitEvidence | undefined
}

/**
 * 组装弹窗与工具共用的全部数据。
 * @param reportRoot - 日报根目录。
 * @param workDate - 目标日期（已规范化）；不给则用今天。
 * @param options - `now` 可注入当前时间（测试用）；`git` 可注入 git 选项以附带当天改动证据。
 * @returns 弹窗所需现状。
 */
export function reportOutline(
  reportRoot: string,
  workDate?: { date: string; month: string },
  options: { now?: Date; git?: GitOptions | undefined } = {},
): ReportOutline {
  const now = options.now ?? new Date()
  const target = workDate ?? today(now)
  const paths = reportPaths(reportRoot, target)
  const exists = existsSync(paths.file)
  const existing = exists ? readFileSync(paths.file, 'utf-8').replace(/\r\n/g, '\n').trimEnd() : ''

  const previousFile = latestReportBefore(reportRoot, target.date)
  const tail = previousFile === undefined ? undefined : readReportTail(previousFile)
  const previousSection = tail === undefined ? undefined : lastSection(tail)

  // 承继只取**末段**（上一份的「今日待办」）里的未完成项。
  // 整份文件扫一遍会把「昨日进度」段的条目一起带进来——那是再上一工作日的快照，
  // 实测会造成候选清单成对重复（每条各出现两次）。
  const candidates = previousSection === undefined ? [] : pendingItems(previousSection.items.join('\n'))

  const git = options.git === undefined ? undefined : gitEvidence(reportRoot, target.date, options.git)

  return {
    date: target.date,
    weekday: dateParts(now).date === target.date ? dateParts(now).weekday : weekdayOf(target.date),
    file: paths.file,
    exists,
    existing,
    previousFile,
    previousTitle: previousSection?.title,
    candidates,
    draftItems: draftNextItems(candidates),
    git,
  }
}

/**
 * 求某个日期是星期几。
 *
 * 只用于历史/指定日期（今天走 `dateParts(new Date())`，不重复推导）。
 * @param date - `yyyy-mm-dd`。
 * @returns 中文星期；日期非法时返回空串。
 */
export function weekdayOf(date: string): string {
  const matched = DATE_RE.exec(date)
  if (!matched) return ''
  const probe = new Date(Number(matched[1]), Number(matched[2]) - 1, Number(matched[3]))
  return WEEKDAYS[probe.getDay()] ?? ''
}

/** 日报文件名（用于跨目录挑最新一份）。 */
export const REPORT_FILE_RE = /^(\d{4}-\d{2}-\d{2})-日报\.txt$/

/**
 * 找出严格早于 `beforeDate` 的**最近一份**日报（按文件名日期比较，不按 mtime）。
 *
 * 为什么不用 mtime：`daily_reports\bak\` 里有一批 `.md` 备份，而且历史文件被
 * 外部工具改过（实测某份 08-04 的 mtime 是 09-08），mtime 排序会挑出一份
 * 根本不是「上一份」的日报。
 * @param reportRoot - 日报根目录。
 * @param beforeDate - 上界（不含），`yyyy-mm-dd`。
 * @returns 最新日报的绝对路径，找不到返回 undefined。
 */
export function latestReportBefore(reportRoot: string, beforeDate?: string): string | undefined {
  let months: string[]
  try {
    months = readdirSync(reportRoot)
  } catch {
    // 根目录还不存在（首次使用）——不是错误，按"无历史"处理。
    return undefined
  }

  let best: { key: string; file: string } | undefined
  for (const month of months) {
    if (!/^\d{4}-\d{2}$/.test(month)) continue

    let entries: string[]
    try {
      entries = readdirSync(join(reportRoot, month))
    } catch {
      continue
    }

    for (const entry of entries) {
      const matched = REPORT_FILE_RE.exec(entry)
      if (!matched) continue
      const date = matched[1]!
      if (beforeDate !== undefined && date >= beforeDate) continue

      const key = `${date}@${month}`
      if (best === undefined || key > best.key) {
        best = { key, file: join(reportRoot, month, entry) }
      }
    }
  }

  return best?.file
}
