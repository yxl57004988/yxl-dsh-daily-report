import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'

/**
 * 插件配置的 schema。
 *
 * 部署方在 cordis 配置里通过行的 `config:` 传入；DSH 的 patch 语义是
 * **整值替换**而不是深合并，所以这里给全默认值，让部署只写要改的键。
 *
 * DSH 0.3 起，可编辑字段声明为 `.volatile()`：`apply` 收到的是 `Volatile<T>`
 * （要 `.get()`）而不是裸值，所以 `resolveDailyConfig` 统一解引用（测试/CLI 仍传
 * 普通值也支持）。执行路径仍保留字面量兜底：CLI 不经过 DSH，改默认值时两处一起改。
 *
 * 另有一条**文件配置**通道（`daily-report.config.json`，见 `readFileConfig`）：
 * 模型/baseUrl/apiKey 这类部署相关的键放那里，改它不需要动 profile。
 */

/**
 * 日报根目录默认值：没有默认值，必须由用户在 设置 → 日报（或配置文件 / CLI 参数）里指定。
 * 保留这个导出名（值为空串）只为兼容旧的引用方；空串时日报工具会提示并终止。
 */
export const DEFAULT_REPORT_ROOT = ''

/** 未配置日报目录时给用户/模型的统一提示。 */
export const REPORT_ROOT_MISSING_ERROR =
  '未配置日报目录，已终止本次操作：请先到「设置 → 日报 → 日报目录」选择或填写目录，再重试（本次没有读取或写入任何日报文件）。'

/** 插件包名，与 package.json 的 name 一致。 */
export const PLUGIN_PACKAGE_NAME = 'yxl-dsh-daily-report'

/**
 * 默认日报格式模板（设置页会直接填入这个值，可继续修改）。
 *
 * 保持与内置的两段式口径一致：第一段用上一份日报的真实日期，
 * 第二段是当天待办；`{{previousItems}}` / `{{items}}` 各自单独成行。
 */
export const DEFAULT_REPORT_TEMPLATE = [
  '{{previousDate}}（昨日进度）',
  '{{previousItems}}',
  '',
  '{{date}}（今日待办）',
  '{{items}}',
].join('\n')

/** 默认的大模型服务地址（OpenAI 兼容的 chat completions 端点）。 */
export const DEFAULT_LLM_BASE_URL = 'https://api.deepseek.com/v1'

/** 默认模型。 */
export const DEFAULT_LLM_MODEL = 'deepseek-chat'

/** 大模型调用配置（草稿生成用）。 */
export interface LlmOptions {
  /** API key；空串表示未配置（此时 `draft` 会明确报错而不是瞎调）。 */
  apiKey: string
  /** 服务地址（OpenAI 兼容）。 */
  baseUrl: string
  /** 模型名。 */
  model: string
  /** 单次调用超时（毫秒）。 */
  timeoutMs: number
  /** 回复长度上限。 */
  maxTokens: number
  /** 采样温度；总结类任务要低。 */
  temperature: number
  /** 输出语言，`zh` 或 `en`。 */
  language: string
}

export const Config = z.object({
  /** 日报根目录（没有默认值，必须配置）；其下按 `{yyyy-mm}` 建子目录。 */
  reportRoot: z.string().default(DEFAULT_REPORT_ROOT).volatile(),
  /**
   * 单条建议上限（字数）。超过仍写入，只在返回值里提示精简。
   * 硬上限（120 字）与细节黑名单是安全约束，**不开放配置**——放开了就等于约束失效。
   */
  itemSoftChars: z.number().default(60),
  /**
   * 返回值里是否附带「上一份日报的未完成事项」。
   * 承继清单直接喂给模型，省掉一次读文件，是「未完成事项承继」约束的执行抓手。
   */
  inlinePendingItems: z.boolean().default(true),
  /**
   * 取当天 git 提交作为日报「证据」的仓库目录。
   *
   * 留空则按 `reportRoot` 反推（上两级目录，通常就是仓库根）。
   * **不会**把提交原文写进日报——它是模型归纳条目的依据，
   * 而日报明确禁止分支名/文件路径这类技术细节。
   */
  gitRepo: z.string().default('').volatile(),
  /** 多个 git 仓库目录（可多选）；非空优先于旧的单值 gitRepo。 */
  gitRepos: z.array(z.string()).default([]).volatile(),
  /** 指定提交作者（git --author 的值，邮箱或姓名）；留空则读各仓库的 user.email。 */
  gitAuthor: z.string().default('').volatile(),
  /** 最多列出多少条提交（超过只给最近的，并标记 truncated）。 */
  gitMaxCommits: z.number().default(40).volatile(),
  /** 是否附带 git 证据（关掉就退化成纯手工/纯会话归纳）。 */
  includeGitEvidence: z.boolean().default(true).volatile(),
  /**
   * 是否把本插件自带的「日报口径」注册成一段系统提示。
   *
   * 关掉后日报规则只存在于工具描述与各段 `description` 里，模型更容易漏掉
   * 承继/两段式/禁技术细节这几条。
   */
  includePromptGuidance: z.boolean().default(true),
  /** 是否在弹窗打开时自动生成一次 AI 草稿（关掉就只用承继项预填）。 */
  draftOnOpen: z.boolean().default(true),
  /**
   * 是否把「素材目录」当日新建/修改的文件内容也算作参考来源。
   * 它与 git 开关彼此独立：可以只开 git、只开目录，或两者都开。
   */
  includeDirectoryEvidence: z.boolean().default(false).volatile(),
  /** 素材目录路径；其下递归查找当日命中 `directoryMatch` 的文件与文件夹。 */
  directoryPath: z.string().default('').volatile(),
  /** 多个素材目录（可多选）；非空优先于旧的单值 directoryPath。 */
  directoryPaths: z.array(z.string()).default([]).volatile(),
  /** 当日判定方式：`created` 按创建时间（Windows birthtime），`modified` 按修改时间。 */
  directoryMatch: z.union(['created', 'modified'] as const).default('created').volatile(),
  /** 素材目录递归深度（1 = 只看这一层）。 */
  directoryMaxDepth: z.number().default(3).volatile(),
  /** 一次最多纳入多少条素材（文本 + 图片 + 文件夹）。 */
  directoryMaxFiles: z.number().default(40).volatile(),
  /** 是否用大模型识别图片内容（关闭时只列文件名）。 */
  directoryReadImages: z.boolean().default(true).volatile(),
  /** 一次最多识别多少张图片（防止素材目录里成百上千张截图一次烧光 token）。 */
  directoryMaxImages: z.number().default(6).volatile(),
  /** 每个文本文件最多摘录多少字符。 */
  directoryTextChars: z.number().default(800).volatile(),
  /** 是否把勾选的 DSH 会话内容也算作参考来源。 */
  includeSessionEvidence: z.boolean().default(false).volatile(),
  /** 勾选的会话 id（设置页的会话勾选列表写入）。 */
  sessionIds: z.array(z.string()).default([]).volatile(),
  /** 每个会话最多摘录多少字符。 */
  sessionMaxChars: z.number().default(3000).volatile(),
  /** 勾选的工作区 id：自动取这些工作区在目标日期有消息的会话（不需要逐会话勾选）。 */
  sessionWorkspaceIds: z.array(z.string()).default([]).volatile(),
  /** 一次最多纳入多少个会话。 */
  sessionMaxSessions: z.number().default(8).volatile(),
  /**
   * 日报格式模板（占位符文本），默认是标准两段式模板。
   * 模板只管排版外壳；条目行仍须符合 `序号.【模块】-【事项】-【进度%，备注】` 的强校验。
   */
  reportTemplate: z.string().default(DEFAULT_REPORT_TEMPLATE).volatile(),
  /**
   * 大模型调用配置（草稿生成用）。
   *
   * 注意：这几项**通常写在 `daily-report.config.json`**，而不是这里——profile 的
   * patch 在工作区外，改一次要权限。这里的同名键优先于文件。
   */
  llm: z.object({
    /** API key；留空则回落到环境变量，再回落到配置文件。 */
    apiKey: z.string().default(''),
    /** 服务地址（OpenAI 兼容）。 */
    baseUrl: z.string().default(DEFAULT_LLM_BASE_URL),
    /** 模型名。 */
    model: z.string().default(DEFAULT_LLM_MODEL),
    /** 单次调用超时（毫秒）。 */
    timeoutMs: z.number().default(120_000),
    /** 回复长度上限。 */
    maxTokens: z.number().default(2_000),
    /** 采样温度；总结类任务要低。 */
    temperature: z.number().default(0.3),
    /** 输出语言，`zh` 或 `en`。 */
    language: z.string().default('zh'),
  }),
})

/** 本插件的配置类型。 */
export type PluginConfig = ReturnType<typeof Config>

/**
 * `resolveDailyConfig` 能接受的输入形状。
 *
 * `.volatile()` 字段在 DSH 的 `apply` 里是稳定引用（`Volatile<T>`，要 `.get()`）；
 * 测试与 CLI 仍直接传普通值。两者都收，便于共用同一份解析逻辑。
 */
export type DailyConfigInput = {
  [K in keyof PluginConfig]?: PluginConfig[K] | (PluginConfig[K] extends { get(): infer V } ? V : never)
}

/** 执行期真正生效的配置（默认值已兜底）。 */
export interface DailyOptions {
  /** 日报根目录绝对路径。 */
  reportRoot: string
  /** 单条建议上限（字数）。 */
  itemSoftChars: number
  /** 是否在返回值里附带未完成事项清单。 */
  inlinePendingItems: boolean
  /** git 证据的仓库目录；空串表示按 reportRoot 反推。 */
  gitRepo: string
  /** 多个 git 仓库目录（已去空、去重）；空数组表示回落到 gitRepo / reportRoot 反推。 */
  gitRepos: string[]
  /** 指定的提交作者过滤串；空串表示读各仓库的 user.email。 */
  gitAuthor: string
  /** git 证据最多列出的提交条数。 */
  gitMaxCommits: number
  /** 是否附带 git 证据。 */
  includeGitEvidence: boolean
  /** 是否注册自带的系统提示段。 */
  includePromptGuidance: boolean
  /** 弹窗打开时是否自动生成一次 AI 草稿。 */
  draftOnOpen: boolean
  /** 是否纳入素材目录证据。 */
  includeDirectoryEvidence: boolean
  /** 素材目录；空串表示未配置。 */
  directoryPath: string
  /** 多个素材目录（已去空、去重）；非空时优先于 directoryPath。 */
  directoryPaths: string[]
  /** 当日判定方式：创建时间 / 修改时间。 */
  directoryMatch: 'created' | 'modified'
  /** 递归深度。 */
  directoryMaxDepth: number
  /** 一次最多纳入的素材条数。 */
  directoryMaxFiles: number
  /** 是否用大模型识别图片内容。 */
  directoryReadImages: boolean
  /** 一次最多识别多少张图片。 */
  directoryMaxImages: number
  /** 每个文本文件最多摘录的字符数。 */
  directoryTextChars: number
  /** 是否纳入勾选的 DSH 会话。 */
  includeSessionEvidence: boolean
  /** 勾选的会话 id。 */
  sessionIds: string[]
  /** 每个会话最多摘录多少字符。 */
  sessionMaxChars: number
  /** 勾选的工作区 id（自动取目标日期有消息的会话）。 */
  sessionWorkspaceIds: string[]
  /** 一次最多纳入多少个会话。 */
  sessionMaxSessions: number
  /** 日报格式模板（默认值为标准两段式模板）。 */
  reportTemplate: string
  /** 大模型调用配置。 */
  llm: LlmOptions
}

/**
 * 文件配置的形状。
 *
 * 刻意**不复用** `DailyOptions`：文件是给人手写的，允许只写几个键，
 * 而 `DailyOptions` 是"解析完之后必然填满"的形状。
 */
export interface FileConfig {
  reportRoot?: string
  itemSoftChars?: number
  gitRepo?: string
  gitRepos?: string[]
  gitAuthor?: string
  gitMaxCommits?: number
  draftOnOpen?: boolean
  includeGitEvidence?: boolean
  includeDirectoryEvidence?: boolean
  directoryPath?: string
  directoryPaths?: string[]
  directoryMatch?: 'created' | 'modified'
  directoryMaxDepth?: number
  directoryMaxFiles?: number
  directoryReadImages?: boolean
  directoryMaxImages?: number
  directoryTextChars?: number
  includeSessionEvidence?: boolean
  sessionIds?: string[]
  sessionMaxChars?: number
  sessionWorkspaceIds?: string[]
  sessionMaxSessions?: number
  reportTemplate?: string
  llm?: Partial<LlmOptions>
}

/**
 * 读取插件随附的 JSON 配置：`<插件根>/daily-report.config.json`。
 *
 * 为什么要有这一层：这些键（模型、baseUrl、apiKey、超时）**不适合写进 profile 的
 * cordis 配置**——profile 在工作区外，改一次要权限；而且草稿生成既可能由 DSH 调，
 * 也可能由独立脚本调，需要一个两边都读得到的位置。
 *
 * 优先级（高 → 低）：显式传参 → 环境变量 → 本文件 → 内置默认值。
 * 文件不存在或不是合法 JSON 时返回空对象（不抛）：缺配置只该降级，不该让插件挂掉。
 * @param pluginRoot - 插件根目录；缺省用本模块所在目录的上一级。
 * @returns 解析出的配置片段；任何异常都得到空对象。
 */
export function readFileConfig(pluginRoot?: string): FileConfig {
  const root = pluginRoot ?? dirname(fileURLToPath(import.meta.url))
  const candidates = [join(root, 'daily-report.config.json'), join(root, '..', 'daily-report.config.json')]

  for (const file of candidates) {
    try {
      const text = readFileSync(file, 'utf-8')
      const parsed: unknown = JSON.parse(text)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as FileConfig
      }
    } catch {
      // 不存在 / 解析失败 / 读不到：试下一个候选位置。
    }
  }

  return {}
}

/**
 * 解析大模型调用的配置。
 *
 * apiKey 的优先级：显式值 → `DSH_DAILY_REPORT_API_KEY` → `DEEPSEEK_API_KEY` → 配置文件。
 * 之所以把环境变量排在文件之前：key 落在磁盘上的 JSON 里是次优做法，环境变量更安全，
 * 显式给了就以它为准。
 * @param config - `apply` 收到的配置（可能含 `llm` 节）。
 * @returns 生效的 LLM 配置；`apiKey` 为空串表示未配置。
 */
export function resolveLlmConfig(config: DailyConfigInput | undefined): LlmOptions {
  const file = readFileConfig()
  const section = config?.llm

  const explicitKey = section?.apiKey?.trim() ?? ''
  const apiKey = explicitKey.length > 0
    ? explicitKey
    : (process.env.DSH_DAILY_REPORT_API_KEY?.trim()
      || process.env.DEEPSEEK_API_KEY?.trim()
      || (file.llm?.apiKey ?? '').trim())

  return {
    apiKey,
    baseUrl: (section?.baseUrl ?? file.llm?.baseUrl ?? DEFAULT_LLM_BASE_URL).replace(/\/+$/, ''),
    model: section?.model ?? file.llm?.model ?? DEFAULT_LLM_MODEL,
    timeoutMs: section?.timeoutMs ?? file.llm?.timeoutMs ?? 120_000,
    maxTokens: section?.maxTokens ?? file.llm?.maxTokens ?? 2_000,
    temperature: section?.temperature ?? file.llm?.temperature ?? 0.3,
    language: section?.language ?? file.llm?.language ?? 'zh',
  }
}

/**
 * 读取一个配置值：`.volatile()` 引用先 `.get()`，普通值原样返回。
 *
 * DSH 0.3 起，`.volatile()` 字段在 host `apply` 的 config 里是 `Volatile<T>`
 * 而不是 T（见 cordis `Volatile` 契约）；不先解引用会把引用对象当值用。
 * @param value - 配置里的原始值（可能是引用、普通值或 undefined）。
 * @returns 解引用后的当前值。
 */
export function readConfigValue<T = unknown>(value: unknown): T | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'object' && typeof (value as { get?: unknown }).get === 'function') {
    return (value as { get(): T | undefined }).get()
  }
  return value as T
}

/** 把数字选项收敛成正整数；不合法就回落到兜底值。 */
function positiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : fallback
}

/**
 * 把配置里的字符串数组收敛成去空、去重、trim 过的列表。
 * 非数组（旧配置里少写/写错）一律当空数组处理。
 */
export function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (trimmed.length === 0 || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

/**
 * 把部署配置解析成执行期配置。
 *
 * ⚠️ 这个兜底必须手写：DSH 不折 schema 默认值（见文件头），所以"没配置"时
 * 走的是这里的字面量。空串按未设置处理，避免配置里写了个空值就把根目录变成
 * 进程 cwd 下的相对路径。
 * @param config - apply 收到的原始配置，键可能缺失。
 * @returns 生效配置。
 */
export function resolveDailyConfig(config: DailyConfigInput | undefined): DailyOptions {
  const file = readFileConfig()
  const rawRoot = readConfigValue<unknown>(config?.reportRoot) ?? file.reportRoot
  const trimmedRoot = typeof rawRoot === 'string' ? rawRoot.trim() : ''

  const rawSoft = readConfigValue<unknown>(config?.itemSoftChars) ?? file.itemSoftChars
  // 下界 1：0 或负数会让「建议精简」对每一行都触发，等于纯噪声。
  const itemSoftChars = typeof rawSoft === 'number' && Number.isFinite(rawSoft) && rawSoft >= 1
    ? Math.floor(rawSoft)
    : 60

  const rawGitRepo = readConfigValue<unknown>(config?.gitRepo) ?? file.gitRepo
  const gitRepo = typeof rawGitRepo === 'string' ? rawGitRepo.trim() : ''
  const rawGitAuthor = readConfigValue<unknown>(config?.gitAuthor) ?? file.gitAuthor
  const gitAuthor = typeof rawGitAuthor === 'string' ? rawGitAuthor.trim() : ''
  let gitRepos = stringList(readConfigValue<unknown>(config?.gitRepos) ?? file.gitRepos)
  if (gitRepos.length === 0 && gitRepo.length > 0) gitRepos = [gitRepo]

  const rawGitMax = readConfigValue<unknown>(config?.gitMaxCommits) ?? file.gitMaxCommits
  const gitMaxCommits = typeof rawGitMax === 'number' && Number.isFinite(rawGitMax) && rawGitMax >= 1
    ? Math.floor(rawGitMax)
    : 40

  const rawDraft = readConfigValue<unknown>(config?.draftOnOpen) ?? file.draftOnOpen

  const configGit = readConfigValue<unknown>(config?.includeGitEvidence)
  const includeGitEvidence = typeof configGit === 'boolean'
    ? configGit
    : (file.includeGitEvidence ?? true)

  const configDirectory = readConfigValue<unknown>(config?.includeDirectoryEvidence)
  const includeDirectoryEvidence = typeof configDirectory === 'boolean'
    ? configDirectory
    : (file.includeDirectoryEvidence ?? false)

  const rawDirectoryPath = readConfigValue<unknown>(config?.directoryPath) ?? file.directoryPath
  const directoryPath = typeof rawDirectoryPath === 'string' ? rawDirectoryPath.trim() : ''
  let directoryPaths = stringList(readConfigValue<unknown>(config?.directoryPaths) ?? file.directoryPaths)
  if (directoryPaths.length === 0 && directoryPath.length > 0) directoryPaths = [directoryPath]

  const rawDirectoryMatch = readConfigValue<unknown>(config?.directoryMatch) ?? file.directoryMatch
  const directoryMatch: 'created' | 'modified' = rawDirectoryMatch === 'modified' ? 'modified' : 'created'

  const rawDirectoryImages = readConfigValue<unknown>(config?.directoryReadImages)
  const directoryReadImages = typeof rawDirectoryImages === 'boolean'
    ? rawDirectoryImages
    : (file.directoryReadImages ?? true)

  const directoryMaxDepth = positiveInt(
    readConfigValue<unknown>(config?.directoryMaxDepth) ?? file.directoryMaxDepth,
    3,
  )
  const directoryMaxFiles = positiveInt(
    readConfigValue<unknown>(config?.directoryMaxFiles) ?? file.directoryMaxFiles,
    40,
  )
  const directoryMaxImages = positiveInt(
    readConfigValue<unknown>(config?.directoryMaxImages) ?? file.directoryMaxImages,
    6,
  )
  const directoryTextChars = positiveInt(
    readConfigValue<unknown>(config?.directoryTextChars) ?? file.directoryTextChars,
    800,
  )

  const configSessionEvidence = readConfigValue<unknown>(config?.includeSessionEvidence)
  const includeSessionEvidence = typeof configSessionEvidence === 'boolean'
    ? configSessionEvidence
    : (file.includeSessionEvidence ?? false)
  const sessionIds = stringList(readConfigValue<unknown>(config?.sessionIds) ?? file.sessionIds)
  const sessionMaxChars = positiveInt(
    readConfigValue<unknown>(config?.sessionMaxChars) ?? file.sessionMaxChars,
    3000,
  )
  const sessionWorkspaceIds = stringList(
    readConfigValue<unknown>(config?.sessionWorkspaceIds) ?? file.sessionWorkspaceIds,
  )
  const sessionMaxSessions = positiveInt(
    readConfigValue<unknown>(config?.sessionMaxSessions) ?? file.sessionMaxSessions,
    8,
  )
  const rawReportTemplate = readConfigValue<unknown>(config?.reportTemplate) ?? file.reportTemplate
  const normalizedTemplate = typeof rawReportTemplate === 'string'
    ? rawReportTemplate.replace(/\r\n/g, '\n').trim()
    : ''
  const reportTemplate = normalizedTemplate.length > 0 ? normalizedTemplate : DEFAULT_REPORT_TEMPLATE

  return {
    // 没有默认目录：空串交给调用方提示「未配置日报目录」并终止，绝不偷偷写相对路径。
    reportRoot: trimmedRoot,
    itemSoftChars,
    inlinePendingItems: readConfigValue<boolean>(config?.inlinePendingItems) !== false,
    gitRepo,
    gitRepos,
    gitAuthor,
    gitMaxCommits,
    includeGitEvidence,
    includePromptGuidance: readConfigValue<boolean>(config?.includePromptGuidance) !== false,
    draftOnOpen: rawDraft !== false,
    includeDirectoryEvidence,
    directoryPath,
    directoryPaths,
    directoryMatch,
    directoryMaxDepth,
    directoryMaxFiles,
    directoryReadImages,
    directoryMaxImages,
    directoryTextChars,
    includeSessionEvidence,
    sessionIds,
    sessionMaxChars,
    sessionWorkspaceIds,
    sessionMaxSessions,
    reportTemplate,
    llm: resolveLlmConfig(config),
  }
}

/**
 * 只存在于「宿主编排」里、但独立 CLI 也需要看到的字段。
 *
 * CLI 每次由 Node 单独启动，拿不到 DSH 的 volatile 引用；所以 host 在启动和
 * 配置变更时把这份快照镜像回 `daily-report.config.json`。读取侧
 * （`resolveDailyConfig`）本来就以 config（host）/文件（CLI）为顺序，所以
 * 独立脚本不需要知道 DSH 的存在。
 */
export interface SharedSettings {
  reportRoot: string
  gitRepo: string
  gitRepos: string[]
  gitAuthor: string
  gitMaxCommits: number
  includeGitEvidence: boolean
  includeDirectoryEvidence: boolean
  directoryPath: string
  directoryPaths: string[]
  directoryMatch: 'created' | 'modified'
  directoryMaxDepth: number
  directoryMaxFiles: number
  directoryReadImages: boolean
  directoryMaxImages: number
  directoryTextChars: number
  includeSessionEvidence: boolean
  sessionIds: string[]
  sessionMaxChars: number
  sessionWorkspaceIds: string[]
  sessionMaxSessions: number
  reportTemplate: string
}

/** 从生效配置里取出要镜像给 CLI 的字段。 */
export function sharedSettings(options: DailyOptions): SharedSettings {
  return {
    reportRoot: options.reportRoot,
    // 旧单值字段继续镜像成数组的第一个，旧脚本/旧版 CLI 也还能读。
    gitRepo: options.gitRepos[0] ?? options.gitRepo,
    gitRepos: options.gitRepos,
    gitAuthor: options.gitAuthor,
    gitMaxCommits: options.gitMaxCommits,
    includeGitEvidence: options.includeGitEvidence,
    includeDirectoryEvidence: options.includeDirectoryEvidence,
    directoryPath: options.directoryPaths[0] ?? options.directoryPath,
    directoryPaths: options.directoryPaths,
    directoryMatch: options.directoryMatch,
    directoryMaxDepth: options.directoryMaxDepth,
    directoryMaxFiles: options.directoryMaxFiles,
    directoryReadImages: options.directoryReadImages,
    directoryMaxImages: options.directoryMaxImages,
    directoryTextChars: options.directoryTextChars,
    includeSessionEvidence: options.includeSessionEvidence,
    sessionIds: options.sessionIds,
    sessionMaxChars: options.sessionMaxChars,
    sessionWorkspaceIds: options.sessionWorkspaceIds,
    sessionMaxSessions: options.sessionMaxSessions,
    reportTemplate: options.reportTemplate,
  }
}

/** 找到实际存在的本地配置文件；没有就指向插件根目录下的候选路径。 */
export function fileConfigPath(): string {
  const root = dirname(fileURLToPath(import.meta.url))
  const candidates = [join(root, 'daily-report.config.json'), join(root, '..', 'daily-report.config.json')]
  return candidates.find((file) => existsSync(file)) ?? candidates[1]!
}

/**
 * 把 host 当前生效的可编辑设置写回本地 JSON（供独立 CLI 读取）。
 *
 * 只覆盖共享字段，`_说明` / `llm` 等文件里的其它键原样保留；用临时文件 +
 * rename 原子替换，避免定时脚本读到半截 JSON。写失败由调用方决定是否忽略
 * （host 不应因磁盘只读而整个加载失败）。
 * @param options - 当前生效配置。
 * @returns 是否真的改了文件（内容没变时不写）。
 */
export function mirrorSharedSettings(options: DailyOptions): boolean {
  const file = fileConfigPath()
  let current: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf-8'))
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      current = parsed as Record<string, unknown>
    }
  } catch {
    // 文件不存在/损坏时用空对象起头，后面补上共享字段。
  }

  const next = { ...current, ...sharedSettings(options) }
  if (JSON.stringify(current) === JSON.stringify(next)) return false

  const temp = `${file}.tmp`
  writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, 'utf-8')
  renameSync(temp, file)
  return true
}
