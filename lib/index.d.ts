import z from "@deepseek-ai/schemastery";
import { Context } from "@deepseek-ai/cordis";
//#region src/config.d.ts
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
export declare const DEFAULT_REPORT_ROOT = "";
/** 大模型调用配置（草稿生成用）。 */
interface LlmOptions {
  /** API key；空串表示未配置（此时 `draft` 会明确报错而不是瞎调）。 */
  apiKey: string;
  /** 服务地址（OpenAI 兼容）。 */
  baseUrl: string;
  /** 模型名。 */
  model: string;
  /** 单次调用超时（毫秒）。 */
  timeoutMs: number;
  /** 回复长度上限。 */
  maxTokens: number;
  /** 采样温度；总结类任务要低。 */
  temperature: number;
  /** 输出语言，`zh` 或 `en`。 */
  language: string;
}
export declare const Config: z<Schemastery.ObjectS<NoInfer<{
  /** 日报根目录（没有默认值，必须配置）；其下按 `{yyyy-mm}` 建子目录。 */
  reportRoot: z<string, string, "volatile-defined">;
  /**
   * 单条建议上限（字数）。超过仍写入，只在返回值里提示精简。
   * 硬上限（120 字）与细节黑名单是安全约束，**不开放配置**——放开了就等于约束失效。
   */
  itemSoftChars: z<number, number, "defined">;
  /**
   * 返回值里是否附带「上一份日报的未完成事项」。
   * 承继清单直接喂给模型，省掉一次读文件，是「未完成事项承继」约束的执行抓手。
   */
  inlinePendingItems: z<boolean, boolean, "defined">;
  /**
   * 取当天 git 提交作为日报「证据」的仓库目录。
   *
   * 留空则按 `reportRoot` 反推（上两级目录，通常就是仓库根）。
   * **不会**把提交原文写进日报——它是模型归纳条目的依据，
   * 而日报明确禁止分支名/文件路径这类技术细节。
   */
  gitRepo: z<string, string, "volatile-defined">;
  /** 多个 git 仓库目录（可多选）；非空优先于旧的单值 gitRepo。 */
  gitRepos: z<NoInfer<string[]>, NoInfer<string[]>, "volatile-defined">;
  /** 指定提交作者（git --author 的值，邮箱或姓名）；留空则读各仓库的 user.email。 */
  gitAuthor: z<string, string, "volatile-defined">;
  /** 最多列出多少条提交（超过只给最近的，并标记 truncated）。 */
  gitMaxCommits: z<number, number, "volatile-defined">;
  /** 是否附带 git 证据（关掉就退化成纯手工/纯会话归纳）。 */
  includeGitEvidence: z<boolean, boolean, "volatile-defined">;
  /**
   * 是否把本插件自带的「日报口径」注册成一段系统提示。
   *
   * 关掉后日报规则只存在于工具描述与各段 `description` 里，模型更容易漏掉
   * 承继/两段式/禁技术细节这几条。
   */
  includePromptGuidance: z<boolean, boolean, "defined">;
  /** 是否在弹窗打开时自动生成一次 AI 草稿（关掉就只用承继项预填）。 */
  draftOnOpen: z<boolean, boolean, "defined">;
  /**
   * 是否把「素材目录」当日新建/修改的文件内容也算作参考来源。
   * 它与 git 开关彼此独立：可以只开 git、只开目录，或两者都开。
   */
  includeDirectoryEvidence: z<boolean, boolean, "volatile-defined">;
  /** 素材目录路径；其下递归查找当日命中 `directoryMatch` 的文件与文件夹。 */
  directoryPath: z<string, string, "volatile-defined">;
  /** 多个素材目录（可多选）；非空优先于旧的单值 directoryPath。 */
  directoryPaths: z<NoInfer<string[]>, NoInfer<string[]>, "volatile-defined">;
  /** 当日判定方式：`created` 按创建时间（Windows birthtime），`modified` 按修改时间。 */
  directoryMatch: z<"created" | "modified", "created" | "modified", "volatile-defined">;
  /** 素材目录递归深度（1 = 只看这一层）。 */
  directoryMaxDepth: z<number, number, "volatile-defined">;
  /** 一次最多纳入多少条素材（文本 + 图片 + 文件夹）。 */
  directoryMaxFiles: z<number, number, "volatile-defined">;
  /** 是否用大模型识别图片内容（关闭时只列文件名）。 */
  directoryReadImages: z<boolean, boolean, "volatile-defined">;
  /** 一次最多识别多少张图片（防止素材目录里成百上千张截图一次烧光 token）。 */
  directoryMaxImages: z<number, number, "volatile-defined">;
  /** 每个文本文件最多摘录多少字符。 */
  directoryTextChars: z<number, number, "volatile-defined">;
  /** 是否把勾选的 DSH 会话内容也算作参考来源。 */
  includeSessionEvidence: z<boolean, boolean, "volatile-defined">;
  /** 勾选的会话 id（设置页的会话勾选列表写入）。 */
  sessionIds: z<NoInfer<string[]>, NoInfer<string[]>, "volatile-defined">;
  /** 每个会话最多摘录多少字符。 */
  sessionMaxChars: z<number, number, "volatile-defined">;
  /** 勾选的工作区 id：自动取这些工作区在目标日期有消息的会话（不需要逐会话勾选）。 */
  sessionWorkspaceIds: z<NoInfer<string[]>, NoInfer<string[]>, "volatile-defined">;
  /** 一次最多纳入多少个会话。 */
  sessionMaxSessions: z<number, number, "volatile-defined">;
  /**
   * 日报格式模板（占位符文本），默认是标准两段式模板。
   * 模板只管排版外壳；条目行仍须符合 `序号.【模块】-【事项】-【进度%，备注】` 的强校验。
   */
  reportTemplate: z<string, string, "volatile-defined">;
  /**
   * 大模型调用配置（草稿生成用）。
   *
   * 注意：这几项**通常写在 `daily-report.config.json`**，而不是这里——profile 的
   * patch 在工作区外，改一次要权限。这里的同名键优先于文件。
   */
  llm: z<Schemastery.ObjectS<NoInfer<{
    /** API key；留空则回落到环境变量，再回落到配置文件。 */
    apiKey: z<string, string, "defined">;
    /** 服务地址（OpenAI 兼容）。 */
    baseUrl: z<string, string, "defined">;
    /** 模型名。 */
    model: z<string, string, "defined">;
    /** 单次调用超时（毫秒）。 */
    timeoutMs: z<number, number, "defined">;
    /** 回复长度上限。 */
    maxTokens: z<number, number, "defined">;
    /** 采样温度；总结类任务要低。 */
    temperature: z<number, number, "defined">;
    /** 输出语言，`zh` 或 `en`。 */
    language: z<string, string, "defined">;
  }>>, Schemastery.ObjectT<NoInfer<{
    /** API key；留空则回落到环境变量，再回落到配置文件。 */
    apiKey: z<string, string, "defined">;
    /** 服务地址（OpenAI 兼容）。 */
    baseUrl: z<string, string, "defined">;
    /** 模型名。 */
    model: z<string, string, "defined">;
    /** 单次调用超时（毫秒）。 */
    timeoutMs: z<number, number, "defined">;
    /** 回复长度上限。 */
    maxTokens: z<number, number, "defined">;
    /** 采样温度；总结类任务要低。 */
    temperature: z<number, number, "defined">;
    /** 输出语言，`zh` 或 `en`。 */
    language: z<string, string, "defined">;
  }>>, "plain">;
}>>, Schemastery.ObjectT<NoInfer<{
  /** 日报根目录（没有默认值，必须配置）；其下按 `{yyyy-mm}` 建子目录。 */
  reportRoot: z<string, string, "volatile-defined">;
  /**
   * 单条建议上限（字数）。超过仍写入，只在返回值里提示精简。
   * 硬上限（120 字）与细节黑名单是安全约束，**不开放配置**——放开了就等于约束失效。
   */
  itemSoftChars: z<number, number, "defined">;
  /**
   * 返回值里是否附带「上一份日报的未完成事项」。
   * 承继清单直接喂给模型，省掉一次读文件，是「未完成事项承继」约束的执行抓手。
   */
  inlinePendingItems: z<boolean, boolean, "defined">;
  /**
   * 取当天 git 提交作为日报「证据」的仓库目录。
   *
   * 留空则按 `reportRoot` 反推（上两级目录，通常就是仓库根）。
   * **不会**把提交原文写进日报——它是模型归纳条目的依据，
   * 而日报明确禁止分支名/文件路径这类技术细节。
   */
  gitRepo: z<string, string, "volatile-defined">;
  /** 多个 git 仓库目录（可多选）；非空优先于旧的单值 gitRepo。 */
  gitRepos: z<NoInfer<string[]>, NoInfer<string[]>, "volatile-defined">;
  /** 指定提交作者（git --author 的值，邮箱或姓名）；留空则读各仓库的 user.email。 */
  gitAuthor: z<string, string, "volatile-defined">;
  /** 最多列出多少条提交（超过只给最近的，并标记 truncated）。 */
  gitMaxCommits: z<number, number, "volatile-defined">;
  /** 是否附带 git 证据（关掉就退化成纯手工/纯会话归纳）。 */
  includeGitEvidence: z<boolean, boolean, "volatile-defined">;
  /**
   * 是否把本插件自带的「日报口径」注册成一段系统提示。
   *
   * 关掉后日报规则只存在于工具描述与各段 `description` 里，模型更容易漏掉
   * 承继/两段式/禁技术细节这几条。
   */
  includePromptGuidance: z<boolean, boolean, "defined">;
  /** 是否在弹窗打开时自动生成一次 AI 草稿（关掉就只用承继项预填）。 */
  draftOnOpen: z<boolean, boolean, "defined">;
  /**
   * 是否把「素材目录」当日新建/修改的文件内容也算作参考来源。
   * 它与 git 开关彼此独立：可以只开 git、只开目录，或两者都开。
   */
  includeDirectoryEvidence: z<boolean, boolean, "volatile-defined">;
  /** 素材目录路径；其下递归查找当日命中 `directoryMatch` 的文件与文件夹。 */
  directoryPath: z<string, string, "volatile-defined">;
  /** 多个素材目录（可多选）；非空优先于旧的单值 directoryPath。 */
  directoryPaths: z<NoInfer<string[]>, NoInfer<string[]>, "volatile-defined">;
  /** 当日判定方式：`created` 按创建时间（Windows birthtime），`modified` 按修改时间。 */
  directoryMatch: z<"created" | "modified", "created" | "modified", "volatile-defined">;
  /** 素材目录递归深度（1 = 只看这一层）。 */
  directoryMaxDepth: z<number, number, "volatile-defined">;
  /** 一次最多纳入多少条素材（文本 + 图片 + 文件夹）。 */
  directoryMaxFiles: z<number, number, "volatile-defined">;
  /** 是否用大模型识别图片内容（关闭时只列文件名）。 */
  directoryReadImages: z<boolean, boolean, "volatile-defined">;
  /** 一次最多识别多少张图片（防止素材目录里成百上千张截图一次烧光 token）。 */
  directoryMaxImages: z<number, number, "volatile-defined">;
  /** 每个文本文件最多摘录多少字符。 */
  directoryTextChars: z<number, number, "volatile-defined">;
  /** 是否把勾选的 DSH 会话内容也算作参考来源。 */
  includeSessionEvidence: z<boolean, boolean, "volatile-defined">;
  /** 勾选的会话 id（设置页的会话勾选列表写入）。 */
  sessionIds: z<NoInfer<string[]>, NoInfer<string[]>, "volatile-defined">;
  /** 每个会话最多摘录多少字符。 */
  sessionMaxChars: z<number, number, "volatile-defined">;
  /** 勾选的工作区 id：自动取这些工作区在目标日期有消息的会话（不需要逐会话勾选）。 */
  sessionWorkspaceIds: z<NoInfer<string[]>, NoInfer<string[]>, "volatile-defined">;
  /** 一次最多纳入多少个会话。 */
  sessionMaxSessions: z<number, number, "volatile-defined">;
  /**
   * 日报格式模板（占位符文本），默认是标准两段式模板。
   * 模板只管排版外壳；条目行仍须符合 `序号.【模块】-【事项】-【进度%，备注】` 的强校验。
   */
  reportTemplate: z<string, string, "volatile-defined">;
  /**
   * 大模型调用配置（草稿生成用）。
   *
   * 注意：这几项**通常写在 `daily-report.config.json`**，而不是这里——profile 的
   * patch 在工作区外，改一次要权限。这里的同名键优先于文件。
   */
  llm: z<Schemastery.ObjectS<NoInfer<{
    /** API key；留空则回落到环境变量，再回落到配置文件。 */
    apiKey: z<string, string, "defined">;
    /** 服务地址（OpenAI 兼容）。 */
    baseUrl: z<string, string, "defined">;
    /** 模型名。 */
    model: z<string, string, "defined">;
    /** 单次调用超时（毫秒）。 */
    timeoutMs: z<number, number, "defined">;
    /** 回复长度上限。 */
    maxTokens: z<number, number, "defined">;
    /** 采样温度；总结类任务要低。 */
    temperature: z<number, number, "defined">;
    /** 输出语言，`zh` 或 `en`。 */
    language: z<string, string, "defined">;
  }>>, Schemastery.ObjectT<NoInfer<{
    /** API key；留空则回落到环境变量，再回落到配置文件。 */
    apiKey: z<string, string, "defined">;
    /** 服务地址（OpenAI 兼容）。 */
    baseUrl: z<string, string, "defined">;
    /** 模型名。 */
    model: z<string, string, "defined">;
    /** 单次调用超时（毫秒）。 */
    timeoutMs: z<number, number, "defined">;
    /** 回复长度上限。 */
    maxTokens: z<number, number, "defined">;
    /** 采样温度；总结类任务要低。 */
    temperature: z<number, number, "defined">;
    /** 输出语言，`zh` 或 `en`。 */
    language: z<string, string, "defined">;
  }>>, "plain">;
}>>, "plain">;
/** 本插件的配置类型。 */
type PluginConfig = ReturnType<typeof Config>;
/**
 * `resolveDailyConfig` 能接受的输入形状。
 *
 * `.volatile()` 字段在 DSH 的 `apply` 里是稳定引用（`Volatile<T>`，要 `.get()`）；
 * 测试与 CLI 仍直接传普通值。两者都收，便于共用同一份解析逻辑。
 */
type DailyConfigInput = { [K in keyof PluginConfig]?: PluginConfig[K] | (PluginConfig[K] extends {
  get(): infer V;
} ? V : never); };
/** 执行期真正生效的配置（默认值已兜底）。 */
interface DailyOptions {
  /** 日报根目录绝对路径。 */
  reportRoot: string;
  /** 单条建议上限（字数）。 */
  itemSoftChars: number;
  /** 是否在返回值里附带未完成事项清单。 */
  inlinePendingItems: boolean;
  /** git 证据的仓库目录；空串表示按 reportRoot 反推。 */
  gitRepo: string;
  /** 多个 git 仓库目录（已去空、去重）；空数组表示回落到 gitRepo / reportRoot 反推。 */
  gitRepos: string[];
  /** 指定的提交作者过滤串；空串表示读各仓库的 user.email。 */
  gitAuthor: string;
  /** git 证据最多列出的提交条数。 */
  gitMaxCommits: number;
  /** 是否附带 git 证据。 */
  includeGitEvidence: boolean;
  /** 是否注册自带的系统提示段。 */
  includePromptGuidance: boolean;
  /** 弹窗打开时是否自动生成一次 AI 草稿。 */
  draftOnOpen: boolean;
  /** 是否纳入素材目录证据。 */
  includeDirectoryEvidence: boolean;
  /** 素材目录；空串表示未配置。 */
  directoryPath: string;
  /** 多个素材目录（已去空、去重）；非空时优先于 directoryPath。 */
  directoryPaths: string[];
  /** 当日判定方式：创建时间 / 修改时间。 */
  directoryMatch: 'created' | 'modified';
  /** 递归深度。 */
  directoryMaxDepth: number;
  /** 一次最多纳入的素材条数。 */
  directoryMaxFiles: number;
  /** 是否用大模型识别图片内容。 */
  directoryReadImages: boolean;
  /** 一次最多识别多少张图片。 */
  directoryMaxImages: number;
  /** 每个文本文件最多摘录的字符数。 */
  directoryTextChars: number;
  /** 是否纳入勾选的 DSH 会话。 */
  includeSessionEvidence: boolean;
  /** 勾选的会话 id。 */
  sessionIds: string[];
  /** 每个会话最多摘录多少字符。 */
  sessionMaxChars: number;
  /** 勾选的工作区 id（自动取目标日期有消息的会话）。 */
  sessionWorkspaceIds: string[];
  /** 一次最多纳入多少个会话。 */
  sessionMaxSessions: number;
  /** 日报格式模板（默认值为标准两段式模板）。 */
  reportTemplate: string;
  /** 大模型调用配置。 */
  llm: LlmOptions;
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
export declare function resolveDailyConfig(config: DailyConfigInput | undefined): DailyOptions;
//#endregion
//#region src/daily.d.ts
/** 标题行格式：`yyyy-mm-dd（标签）`，如 `2026-09-08（今日待办）`。 */
export declare const TITLE_RE: RegExp;
/** 严格日期格式。 */
export declare const DATE_RE: RegExp;
/** 条目行：以「序号.」或「序号、」开头。 */
export declare const ITEM_RE: RegExp;
/** 单条整行硬上限（超过直接拒绝，防止粘贴长文/堆栈）。 */
export declare const ITEM_MAX_CHARS = 120;
/** 单条建议上限（超过仍写入，但返回精简提示）。 */
export declare const ITEM_SOFT_CHARS = 60;
/**
 * 技术过程细节黑名单：命中即拒绝，这些内容应放方案/执行结果文件。
 *
 * 放宽任何一条都会让「简短直观」约束在执行面失效。
 */
export declare const ITEM_FORBIDDEN: readonly {
  re: RegExp;
  label: string;
}[];
/** 单个日期时间的展示字段。 */
interface DateParts {
  /** `yyyy-mm-dd`。 */
  date: string;
  /** `yyyy-mm`，用于目录名。 */
  month: string;
  /** 中文星期，如 `周一`。 */
  weekday: string;
}
/** 日报正文的校验结果。 */
interface DailyLint {
  /** 拒绝写入的问题（任一存在即不落盘）。 */
  errors: string[];
  /** 仅提示精简的问题。 */
  softs: string[];
  /** 合规条目数。 */
  itemCount: number;
  /** 正文里标题行的数量。 */
  titleCount: number;
}
/**
 * 把 Date 拆成日报用的展示字段。
 *
 * 用**本地时间**的 getFullYear/getMonth/getDate，不走 toISOString：
 * 后者按 UTC 切日，东八区在 08:00 之前会把日期算成前一天。
 * @param at - 时间点。
 * @returns 日期、月份与中文星期。
 */
export declare function dateParts(at: Date): DateParts;
/**
 * 今天的日期。
 * @param now - 可注入的当前时间，便于测试。
 * @returns 今日的展示字段。
 */
export declare function today(now?: Date): DateParts;
/**
 * 校验 `work_date` 是不是一个真实存在的日期。
 *
 * 只测正则会把 `2026-13-45` 当合法值放过去，于是静默建出一个假目录。
 * 这里额外回代 Date 的三个字段做一次往返比对。
 * @param value - 待校验的日期串。
 * @returns 合法返回 `yyyy-mm`，否则 undefined。
 */
export declare function parseWorkDate(value: string): {
  date: string;
  month: string;
} | undefined;
/**
 * 日报文件路径：`{reportRoot}\{yyyy-mm}\{yyyy-mm-dd}-日报.txt`。
 * @param reportRoot - 日报根目录。
 * @param workDate - 已规范化的日期。
 * @returns 目录与文件路径。
 */
export declare function reportPaths(reportRoot: string, workDate: {
  date: string;
  month: string;
}): {
  dir: string;
  file: string;
};
/**
 * 归一化正文：统一换行、剥首尾空白、把连续空行压成一个。
 * @param content - 模型传入的原始正文。
 * @returns 归一化后的正文。
 */
export declare function normalizeContent(content: string): string;
/**
 * 日报「简短直观」硬校验：返回 errors（拒绝写入）与 softs（仅提示）。
 * @param content - 已归一化的正文（可含标题行）。
 * @param template - 自定义日报模板；给出时放行模板里的普通文字行（如自定义小标题）。
 * @returns 校验结果，绝不抛异常。
 */
export declare function lintDailyContent(content: string, template?: string): DailyLint;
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
export declare function ensureTitle(content: string, workDate: string): {
  body: string;
  autoTitled: boolean;
};
/**
 * 读取已有日报的末尾，用于「承继」判断。
 * @param file - 日报文件路径。
 * @returns 文件存在且可读时返回末尾片段，否则 undefined。
 */
export declare function readReportTail(file: string): string | undefined;
/**
 * 取末尾最后一个标题行，作为追加块的段归属参考。
 * @param text - 已有文件内容（或它的末尾片段）。
 * @returns 标题行文本，找不到返回 undefined。
 */
export declare function lastTitleLine(text: string): string | undefined;
/**
 * 判断一行条目是否**未完成**。
 * @param line - 已 trim 的条目行。
 * @returns 未完成返回 true；行不是条目时也返回 false。
 */
export declare function isPendingItem(line: string): boolean;
/**
 * 从已有文件里挑出「未完成事项」，作为承继清单。
 *
 * 解析失败（读不到、没条目）返回空数组——这是**提示**，不该阻断写入。
 * @param text - 已有文件内容或末尾片段。
 * @returns 需承继的条目行原文。
 */
export declare function pendingItems(text: string): string[];
/** 日报里的一个分段。 */
interface ReportSection {
  /** 段标题行原文，如 `2026-09-30（今日待办）`。 */
  title: string;
  /**
   * 标题行里的日期部分。
   *
   * 显式写成 `| undefined`（而不是 `date?: string`）：本仓库开启
   * `exactOptionalPropertyTypes`，可选属性**不允许**被赋 `undefined`，
   * 而标题行缺日期恰恰是合法情形（旧文件的手写标题）。
   */
  date: string | undefined;
  /** 段内条目行原文（按出现顺序，未做筛选）。 */
  items: string[];
}
/**
 * 把日报正文按标题行切成若干段。
 *
 * 标题行之前的散条目归到首段（`title` 为空串），这样不规范的旧文件也能解析，
 * 而不是整份丢掉。
 * @param text - 日报全文。
 * @returns 分段列表。
 */
export declare function parseSections(text: string): ReportSection[];
/**
 * 取「最后一天」那一段（即 `{当日}（今日待办）`），用于推导次日承继。
 * @param text - 日报全文。
 * @returns 最后一段；无内容时返回 undefined。
 */
export declare function lastSection(text: string): ReportSection | undefined;
/**
 * 构造次日条目草稿：把上一份未完成的条目原样带过来，行号重新编号。
 *
 * 为什么重新编号：原条目可能从 `4.` 开始（昨日已完成的不再重复），
 * 直接照抄会得到 `4.` 打头的清单，人工还得手工改号。
 * @param items - 未完成条目原文（可含任意行号）。
 * @param startIndex - 起始序号，默认 1。
 * @returns 重新编号后的条目行。
 */
export declare function draftNextItems(items: readonly string[], startIndex?: number): string[];
/**
 * 生成「提交到平台」用的粘贴文本：两段原文，每条一个 `<p>`，尖括号转义。
 *
 * 这里只负责把**本地日报**转成可粘贴的 HTML 片段（每条一个 `<p>`，尖括号转义），
 * 平台报送本身不经过本插件。
 * @param text - 日报全文。
 * @returns 带段小标题的粘贴文本。
 */
export declare function submissionText(text: string): string;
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
export declare function softWarnings(body: string, itemSoftChars: number): string[];
/** 一次写入的物理结果。 */
interface WriteOutcome {
  file: string;
  /** 归属目录 `yyyy-mm`。 */
  month: string;
  /** 写入前文件是否已存在。 */
  existed: boolean;
  /** 是否走了追加。 */
  appended: boolean;
  /** 写入后文件的字符数。 */
  chars: number;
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
export declare function writeReport(reportRoot: string, workDate: {
  date: string;
  month: string;
}, body: string, append: boolean): WriteOutcome;
/** 一次 git 提交（日报的"当天到底动了什么"证据）。 */
interface CommitInfo {
  /** 短 hash。 */
  hash: string;
  /** 提交时间 `HH:mm`。 */
  time: string;
  /** 作者名。 */
  author: string;
  /** 提交标题（`feat(scope): 说明` 这类）。 */
  subject: string;
  /** 改动文件数。 */
  files: number;
  /** 改动最集中的前几个目录（`app/core` 这种两段式，不含文件名）。 */
  dirs: string[];
}
/** 给定日期的 git 证据。 */
interface GitEvidence {
  /** 查询的仓库目录。 */
  repo: string;
  /** 查询的日期。 */
  date: string;
  /** 是否成功取到（仓库不存在 / 未安装 git / 超时都会是 false）。 */
  ok: boolean;
  /** 失败原因（`ok=false` 时给出，供提示与排查）。 */
  reason: string | undefined;
  /** 当天提交总数（可能大于 `commits.length`，见 truncated）。 */
  total: number;
  /** 是否因上限被截断。 */
  truncated: boolean;
  /** 提交明细（已按时间倒序）。 */
  commits: CommitInfo[];
  /** 实际生效的作者过滤条件；未过滤时为 undefined。 */
  author: string | undefined;
  /** 是否按作者过滤过（false 表示这是全仓库当天的提交，含他人）。 */
  filteredByAuthor: boolean;
  /** 工作区未提交的改动文件数（`git status --short` 行数）。 */
  dirtyFiles: number;
  /** 面向模型的整段文本；`ok=false` 或当天无提交时为空串。 */
  text: string;
}
/** 取 git 证据的选项。 */
interface GitOptions {
  /** 仓库目录；空串/未设置时按 `reportRoot` 反推（见 `resolveGitRepo`）。 */
  repo?: string | undefined;
  /**
   * 提交作者过滤（邮箱或姓名）。个人日报只该归纳**自己**的提交；
   * 留空表示不过滤（`git config` 里也取不到时才这样）。
   */
  author?: string | undefined;
  /** 最多列出多少条提交。 */
  maxCommits?: number | undefined;
  /** 命令超时（毫秒）。 */
  timeoutMs?: number | undefined;
}
/**
 * 求某个日期之前最近的工作日。
 *
 * 日报的"昨天"是**上一个工作日**：周一写日报时上一段应是上周五而不是周日。
 * （只跳周末，不含法定节假日——本机没有节假日表。）
 * @param date - 基准日期 `yyyy-mm-dd`。
 * @returns 上一个工作日；日期非法时返回空串。
 */
export declare function previousWorkdayOf(date: string): string;
/**
 * 求某个日期之后最近的工作日。
 * @param date - 基准日期 `yyyy-mm-dd`。
 * @returns 下一个工作日；日期非法时原样返回。
 */
declare function nextWorkdayOf(date: string): string;
/**
 * 供弹窗读取的「今日日报现状」。
 *
 * 弹窗（Python/PowerShell 壳）**不自己解析日报**——格式规则只有这一份实现，
 * 壳只把这里的结果渲染成表单，避免两套判定打架。
 */
interface ReportOutline {
  /** 目标日期 `yyyy-mm-dd`。 */
  date: string;
  /** 中文星期。 */
  weekday: string;
  /** 目标文件绝对路径。 */
  file: string;
  /** 目标文件是否已存在（决定写入是按段替换还是新建）。 */
  exists: boolean;
  /** 已有文件全文；不存在时为空串。 */
  existing: string;
  /** 上一份日报的路径（用于展示「承继自哪天」）。 */
  previousFile: string | undefined;
  /** 上一份日报的「最后一段」标题行。 */
  previousTitle: string | undefined;
  /** 上一份日报的未完成条目原文（未重新编号）。 */
  candidates: string[];
  /** 已重新编号的次日草稿条目，可直接作为弹窗预填值。 */
  draftItems: string[];
  /** 当天的 git 证据；未启用或非 git 仓库时为 undefined。 */
  git: GitEvidence | undefined;
}
/**
 * 组装弹窗与工具共用的全部数据。
 * @param reportRoot - 日报根目录。
 * @param workDate - 目标日期（已规范化）；不给则用今天。
 * @param options - `now` 可注入当前时间（测试用）；`git` 可注入 git 选项以附带当天改动证据。
 * @returns 弹窗所需现状。
 */
export declare function reportOutline(reportRoot: string, workDate?: {
  date: string;
  month: string;
}, options?: {
  now?: Date;
  git?: GitOptions | undefined;
}): ReportOutline;
/**
 * 求某个日期是星期几。
 *
 * 只用于历史/指定日期（今天走 `dateParts(new Date())`，不重复推导）。
 * @param date - `yyyy-mm-dd`。
 * @returns 中文星期；日期非法时返回空串。
 */
export declare function weekdayOf(date: string): string;
/** 日报文件名（用于跨目录挑最新一份）。 */
export declare const REPORT_FILE_RE: RegExp;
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
export declare function latestReportBefore(reportRoot: string, beforeDate?: string): string | undefined;
//#endregion
//#region src/directory.d.ts
/** 当日判定方式。 */
type DirectoryMatch = 'created' | 'modified';
/** 扫描素材目录的选项。 */
interface DirectoryScanOptions {
  /** 素材目录（绝对或相对路径）。 */
  dir: string;
  /** 目标日期 yyyy-mm-dd（本地时区当天 00:00–24:00）。 */
  date: string;
  /** 按创建时间还是修改时间判定「当日」。 */
  match: DirectoryMatch;
  /** 递归层数，1 = 只看目录本身这一层。 */
  maxDepth: number;
  /** 最多纳入多少条素材。 */
  maxFiles: number;
  /** 每个文本文件最多摘录多少字符。 */
  textChars: number;
  /** 是否识别图片内容。 */
  readImages: boolean;
  /** 最多识别多少张图片。 */
  maxImages: number;
  /** 图片识别用的大模型配置；缺省或没有 key 时只列图片文件名。 */
  llm?: LlmOptions;
  /** 需要跳过的绝对路径（例如日报根目录本身，避免把日报当素材）。 */
  excludePaths?: readonly string[];
}
/** 一条素材。 */
interface DirectoryItem {
  /** 绝对路径。 */
  path: string;
  /** 相对素材目录的路径（用 / 分隔）。 */
  rel: string;
  /** 文件/文件夹名。 */
  name: string;
  /** 类型。 */
  kind: 'text' | 'image' | 'other' | 'folder';
  /** 字节数；文件夹为 0。 */
  bytes: number;
  /** 命中当日的时刻（本地 HH:mm）。 */
  time: string;
  /** 该时刻的毫秒时间戳（排序用）。 */
  timeMs: number;
  /** 文本摘录（仅 text）。 */
  excerpt?: string;
  /** 图片描述（仅 image，识别成功时）。 */
  description?: string;
  /** 附加说明（例如：文件过大、二进制已跳过、识别失败）。 */
  note?: string;
}
/** 一次目录扫描的结果。 */
interface DirectoryEvidence {
  ok: boolean;
  dir: string;
  date: string;
  match: DirectoryMatch;
  /** 当日命中的素材总数（截断前）。 */
  total: number;
  /** 纳入的素材（最多 maxFiles 条）。 */
  items: DirectoryItem[];
  /** 是否因 maxFiles 截断。 */
  truncated: boolean;
  /** 扫描失败原因（目录不存在、没配置等）。 */
  error?: string;
  /** 识别阶段的汇总提示。 */
  notes?: string[];
}
/**
 * 同步扫描素材目录（文本摘录在这里完成；图片描述需要异步，见
 * {@link enrichDirectoryImages}）。
 * @param options - 扫描选项。
 * @returns 证据；任何异常都收敛成 `ok:false`。
 */
export declare function scanDirectory(options: DirectoryScanOptions): DirectoryEvidence;
/**
 * 给扫描结果里的图片补上描述（必要时调视觉大模型，带磁盘缓存）。
 *
 * 只改传入的 evidence 对象（就地填 `description` / `note` / `notes`），不抛异常。
 * @param evidence - {@link scanDirectory} 的结果。
 * @param options - 同扫描选项（用 llm / readImages / maxImages）。
 * @returns 同一个 evidence（便于链式调用）。
 */
export declare function enrichDirectoryImages(evidence: DirectoryEvidence, options: Pick<DirectoryScanOptions, 'readImages' | 'maxImages' | 'llm'>): Promise<DirectoryEvidence>;
/**
 * 把目录证据渲染成给模型看的文本块。
 * @param evidence - 扫描 + 识别后的证据。
 * @returns 文本块；不可用时也会给出原因（便于用户修目录）。
 */
export declare function renderDirectoryEvidence(evidence: DirectoryEvidence): string;
//#endregion
//#region src/session.d.ts
/** 一条从会话里摘出来的消息。 */
interface SessionEvidenceMessage {
  role: 'user' | 'assistant';
  /** 本地时间 HH:mm。 */
  time: string;
  text: string;
}
/** 一个会话的证据。 */
interface SessionEvidence {
  ok: boolean;
  sessionId: string;
  title: string | undefined;
  cwd: string | undefined;
  /** 目标日期当天命中的人/助手消息数（截断前）。 */
  messageCount: number;
  /** 实际摘出来的消息（按原顺序）。 */
  messages: SessionEvidenceMessage[];
  /** 是否因为字符预算丢了内容。 */
  truncated: boolean;
  /** 实际摘录的字符数。 */
  totalChars: number;
  /** 读取失败原因。 */
  reason?: string;
}
/**
 * 读取一批勾选会话的证据。
 * @param persistence - `ctx.sessionPersistence`。
 * @param options - 会话 id 列表、目标日期、每会话字符预算。
 * @returns 每个会话一条证据（保持输入顺序）。
 */
export declare function collectSessionEvidence(persistence: unknown, options: {
  sessionIds: readonly string[];
  date: string;
  maxChars: number;
}): Promise<SessionEvidence[]>;
/**
 * 把会话证据渲染成给模型看的文本块。
 * @param evidences - 会话证据列表。
 * @param date - 目标日期。
 * @returns 文本块；没有可用内容时也给出简短的计数说明。
 */
export declare function renderSessionEvidence(evidences: readonly SessionEvidence[], date: string): string;
/**
 * 把会话证据变成可直接塞进 `daily_report` 取证回执的文本块。
 * @param persistence - `ctx.sessionPersistence`（可为 undefined）。
 * @param options - 勾选的会话、目标日期、每会话预算。
 * @returns 以两个换行开头的文本块；没有勾选会话时返回空串。
 */
export declare function sessionBlockText(persistence: unknown, options: {
  sessionIds: readonly string[];
  date: string;
  maxChars: number;
}): Promise<string>;
//#endregion
//#region src/index.d.ts
/** Loader 条目的显示名。 */
export declare const name = "yxl-dsh-daily-report";
/** 需要的服务；DSH 等它们就绪后才执行 apply。 */
export declare const inject: string[];
/**
 * 本插件注册的系统提示段名。
 *
 * 带插件前缀：段名在 scope 内必须唯一，重复注册会抛错；用裸名 `daily-report`
 * 容易与将来的其它段撞名。
 */
export declare const DAILY_REPORT_SECTION = "plugin:daily-report-guidance";
/**
 * 提示段的排序位。
 *
 * 9500：排在全部工具段（≤5000）之后、交付物引用（9000）附近，属于"补充规则"
 * 的区间；同时避开 `dsh-system-prompt` 的自留位（-1000 ~ 10200 里那些具名常量），
 * 不去和 harness 自己的段抢位置。外部插件的 order 只需是有限数即可。
 */
export declare const DAILY_REPORT_SECTION_ORDER = 9500;
/**
 * 把当天 git 证据转成回执里的一段文本。
 * @param options - 生效配置。
 * @param date - 目标日期。
 * @returns 文本块；未启用、非 git 仓库或当天无提交时返回空串。
 */
export declare function gitBlock(options: DailyOptions, date: string): string;
/**
 * 采集「目录素材」证据并渲染成文本块。
 *
 * 只在 `includeDirectoryEvidence` 打开时工作：扫描 → （可选）识别图片 → 渲染。
 * 任何问题都收敛成回执里的一行说明，不抛异常（素材目录写错不该让工具不可用）。
 * @param options - 当前生效配置。
 * @param date - 目标日期 `yyyy-mm-dd`。
 * @returns 以两个换行开头的文本块；未启用时返回空串。
 */
export declare function directoryBlock(options: DailyOptions, date: string): Promise<string>;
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
export declare function sessionBlock(ctx: Context, options: DailyOptions, date: string): Promise<string>;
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
export declare function guidanceText(options: DailyOptions, now?: Date): string;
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
export declare function coerceArg(value: unknown): string;
/**
 * 拼出「上一份日报的未完成事项」提示块。
 * @param reportRoot - 日报根目录。
 * @param enabled - 配置开关。
 * @param beforeDate - 只考虑严格早于该日期的日报（今日再写时不该把今天当"上一份"）。
 * @returns 文本块；无历史或关闭开关时返回空串。
 */
export declare function pendingHint(reportRoot: string, enabled: boolean, beforeDate?: string): string;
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
export declare function renderEvidence(options: DailyOptions, workDate: {
  date: string;
  month: string;
}, weekday: string, directoryBlock?: string, sessionBlock?: string): string;
/**
 * 返回已配置的日报根目录；为空时抛出明确提示并终止当前工具调用。
 * @param options - 生效配置。
 * @returns 非空的日报根目录。
 */
export declare function requireReportRoot(options: DailyOptions): string;
/**
 * 把一次写入渲染成面向模型的回执。
 * @param outcome - 写入的物理结果。
 * @param detail - 本次写入的语义细节。
 * @returns 多行文本。
 */
export declare function renderReceipt(outcome: {
  file: string;
  month: string;
  existed: boolean;
  appended: boolean;
  chars: number;
}, detail: {
  workDate: string;
  weekday: string;
  autoTitled: boolean;
  itemCount: number;
  softs: string[];
  pending: string;
  git: string;
}): string;
/**
 * 注册 `daily_report` 工具。
 * @param ctx - 携带 `tools` 注册表的插件上下文。
 * @param config - 部署配置。
 */
export declare function apply(ctx: Context, config: DailyConfigInput | undefined): void;
//#endregion
export { type DailyLint, type DailyOptions, type DateParts, type DirectoryEvidence, type DirectoryItem, type DirectoryScanOptions, type PluginConfig, type ReportOutline, type ReportSection, type SessionEvidence, type SessionEvidenceMessage, type WriteOutcome, nextWorkdayOf as nextWorkday };
//# sourceMappingURL=index.d.ts.map