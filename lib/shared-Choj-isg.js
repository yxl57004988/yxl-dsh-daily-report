import { appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import z from "@deepseek-ai/schemastery";
import { homedir, tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
//#region src/config.ts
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
const DEFAULT_REPORT_ROOT = "";
/** 未配置日报目录时给用户/模型的统一提示。 */
const REPORT_ROOT_MISSING_ERROR = "未配置日报目录，已终止本次操作：请先到「设置 → 日报 → 日报目录」选择或填写目录，再重试（本次没有读取或写入任何日报文件）。";
/**
* 默认日报格式模板（设置页会直接填入这个值，可继续修改）。
*
* 保持与内置的两段式口径一致：第一段用上一份日报的真实日期，
* 第二段是当天待办；`{{previousItems}}` / `{{items}}` 各自单独成行。
*/
const DEFAULT_REPORT_TEMPLATE = [
	"{{previousDate}}（昨日进度）",
	"{{previousItems}}",
	"",
	"{{date}}（今日待办）",
	"{{items}}"
].join("\n");
const Config = z.object({
	/** 日报根目录（没有默认值，必须配置）；其下按 `{yyyy-mm}` 建子目录。 */
	reportRoot: z.string().default("").volatile(),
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
	gitRepo: z.string().default("").volatile(),
	/** 多个 git 仓库目录（可多选）；非空优先于旧的单值 gitRepo。 */
	gitRepos: z.array(z.string()).default([]).volatile(),
	/** 指定提交作者（git --author 的值，邮箱或姓名）；留空则读各仓库的 user.email。 */
	gitAuthor: z.string().default("").volatile(),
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
	directoryPath: z.string().default("").volatile(),
	/** 多个素材目录（可多选）；非空优先于旧的单值 directoryPath。 */
	directoryPaths: z.array(z.string()).default([]).volatile(),
	/** 当日判定方式：`created` 按创建时间（Windows birthtime），`modified` 按修改时间。 */
	directoryMatch: z.union(["created", "modified"]).default("created").volatile(),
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
	sessionMaxChars: z.number().default(3e3).volatile(),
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
		apiKey: z.string().default(""),
		/** 服务地址（OpenAI 兼容）。 */
		baseUrl: z.string().default("https://api.deepseek.com/v1"),
		/** 模型名。 */
		model: z.string().default("deepseek-chat"),
		/** 单次调用超时（毫秒）。 */
		timeoutMs: z.number().default(12e4),
		/** 回复长度上限。 */
		maxTokens: z.number().default(2e3),
		/** 采样温度；总结类任务要低。 */
		temperature: z.number().default(.3),
		/** 输出语言，`zh` 或 `en`。 */
		language: z.string().default("zh")
	})
});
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
function readFileConfig(pluginRoot) {
	const root = pluginRoot ?? dirname(fileURLToPath(import.meta.url));
	const candidates = [join(root, "daily-report.config.json"), join(root, "..", "daily-report.config.json")];
	for (const file of candidates) try {
		const text = readFileSync(file, "utf-8");
		const parsed = JSON.parse(text);
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
	} catch {}
	return {};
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
function resolveLlmConfig(config) {
	const file = readFileConfig();
	const section = config?.llm;
	const explicitKey = section?.apiKey?.trim() ?? "";
	return {
		apiKey: explicitKey.length > 0 ? explicitKey : process.env.DSH_DAILY_REPORT_API_KEY?.trim() || process.env.DEEPSEEK_API_KEY?.trim() || (file.llm?.apiKey ?? "").trim(),
		baseUrl: (section?.baseUrl ?? file.llm?.baseUrl ?? "https://api.deepseek.com/v1").replace(/\/+$/, ""),
		model: section?.model ?? file.llm?.model ?? "deepseek-chat",
		timeoutMs: section?.timeoutMs ?? file.llm?.timeoutMs ?? 12e4,
		maxTokens: section?.maxTokens ?? file.llm?.maxTokens ?? 2e3,
		temperature: section?.temperature ?? file.llm?.temperature ?? .3,
		language: section?.language ?? file.llm?.language ?? "zh"
	};
}
/**
* 读取一个配置值：`.volatile()` 引用先 `.get()`，普通值原样返回。
*
* DSH 0.3 起，`.volatile()` 字段在 host `apply` 的 config 里是 `Volatile<T>`
* 而不是 T（见 cordis `Volatile` 契约）；不先解引用会把引用对象当值用。
* @param value - 配置里的原始值（可能是引用、普通值或 undefined）。
* @returns 解引用后的当前值。
*/
function readConfigValue(value) {
	if (value === void 0 || value === null) return void 0;
	if (typeof value === "object" && typeof value.get === "function") return value.get();
	return value;
}
/** 把数字选项收敛成正整数；不合法就回落到兜底值。 */
function positiveInt(value, fallback) {
	return typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
}
/**
* 把配置里的字符串数组收敛成去空、去重、trim 过的列表。
* 非数组（旧配置里少写/写错）一律当空数组处理。
*/
function stringList(value) {
	if (!Array.isArray(value)) return [];
	const seen = /* @__PURE__ */ new Set();
	const out = [];
	for (const item of value) {
		if (typeof item !== "string") continue;
		const trimmed = item.trim();
		if (trimmed.length === 0 || seen.has(trimmed)) continue;
		seen.add(trimmed);
		out.push(trimmed);
	}
	return out;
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
function resolveDailyConfig(config) {
	const file = readFileConfig();
	const rawRoot = readConfigValue(config?.reportRoot) ?? file.reportRoot;
	const trimmedRoot = typeof rawRoot === "string" ? rawRoot.trim() : "";
	const rawSoft = readConfigValue(config?.itemSoftChars) ?? file.itemSoftChars;
	const itemSoftChars = typeof rawSoft === "number" && Number.isFinite(rawSoft) && rawSoft >= 1 ? Math.floor(rawSoft) : 60;
	const rawGitRepo = readConfigValue(config?.gitRepo) ?? file.gitRepo;
	const gitRepo = typeof rawGitRepo === "string" ? rawGitRepo.trim() : "";
	const rawGitAuthor = readConfigValue(config?.gitAuthor) ?? file.gitAuthor;
	const gitAuthor = typeof rawGitAuthor === "string" ? rawGitAuthor.trim() : "";
	let gitRepos = stringList(readConfigValue(config?.gitRepos) ?? file.gitRepos);
	if (gitRepos.length === 0 && gitRepo.length > 0) gitRepos = [gitRepo];
	const rawGitMax = readConfigValue(config?.gitMaxCommits) ?? file.gitMaxCommits;
	const gitMaxCommits = typeof rawGitMax === "number" && Number.isFinite(rawGitMax) && rawGitMax >= 1 ? Math.floor(rawGitMax) : 40;
	const rawDraft = readConfigValue(config?.draftOnOpen) ?? file.draftOnOpen;
	const configGit = readConfigValue(config?.includeGitEvidence);
	const includeGitEvidence = typeof configGit === "boolean" ? configGit : file.includeGitEvidence ?? true;
	const configDirectory = readConfigValue(config?.includeDirectoryEvidence);
	const includeDirectoryEvidence = typeof configDirectory === "boolean" ? configDirectory : file.includeDirectoryEvidence ?? false;
	const rawDirectoryPath = readConfigValue(config?.directoryPath) ?? file.directoryPath;
	const directoryPath = typeof rawDirectoryPath === "string" ? rawDirectoryPath.trim() : "";
	let directoryPaths = stringList(readConfigValue(config?.directoryPaths) ?? file.directoryPaths);
	if (directoryPaths.length === 0 && directoryPath.length > 0) directoryPaths = [directoryPath];
	const directoryMatch = (readConfigValue(config?.directoryMatch) ?? file.directoryMatch) === "modified" ? "modified" : "created";
	const rawDirectoryImages = readConfigValue(config?.directoryReadImages);
	const directoryReadImages = typeof rawDirectoryImages === "boolean" ? rawDirectoryImages : file.directoryReadImages ?? true;
	const directoryMaxDepth = positiveInt(readConfigValue(config?.directoryMaxDepth) ?? file.directoryMaxDepth, 3);
	const directoryMaxFiles = positiveInt(readConfigValue(config?.directoryMaxFiles) ?? file.directoryMaxFiles, 40);
	const directoryMaxImages = positiveInt(readConfigValue(config?.directoryMaxImages) ?? file.directoryMaxImages, 6);
	const directoryTextChars = positiveInt(readConfigValue(config?.directoryTextChars) ?? file.directoryTextChars, 800);
	const configSessionEvidence = readConfigValue(config?.includeSessionEvidence);
	const includeSessionEvidence = typeof configSessionEvidence === "boolean" ? configSessionEvidence : file.includeSessionEvidence ?? false;
	const sessionIds = stringList(readConfigValue(config?.sessionIds) ?? file.sessionIds);
	const sessionMaxChars = positiveInt(readConfigValue(config?.sessionMaxChars) ?? file.sessionMaxChars, 3e3);
	const sessionWorkspaceIds = stringList(readConfigValue(config?.sessionWorkspaceIds) ?? file.sessionWorkspaceIds);
	const sessionMaxSessions = positiveInt(readConfigValue(config?.sessionMaxSessions) ?? file.sessionMaxSessions, 8);
	const rawReportTemplate = readConfigValue(config?.reportTemplate) ?? file.reportTemplate;
	const normalizedTemplate = typeof rawReportTemplate === "string" ? rawReportTemplate.replace(/\r\n/g, "\n").trim() : "";
	const reportTemplate = normalizedTemplate.length > 0 ? normalizedTemplate : DEFAULT_REPORT_TEMPLATE;
	return {
		reportRoot: trimmedRoot,
		itemSoftChars,
		inlinePendingItems: readConfigValue(config?.inlinePendingItems) !== false,
		gitRepo,
		gitRepos,
		gitAuthor,
		gitMaxCommits,
		includeGitEvidence,
		includePromptGuidance: readConfigValue(config?.includePromptGuidance) !== false,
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
		llm: resolveLlmConfig(config)
	};
}
/** 从生效配置里取出要镜像给 CLI 的字段。 */
function sharedSettings(options) {
	return {
		reportRoot: options.reportRoot,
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
		reportTemplate: options.reportTemplate
	};
}
/** 找到实际存在的本地配置文件；没有就指向插件根目录下的候选路径。 */
function fileConfigPath() {
	const root = dirname(fileURLToPath(import.meta.url));
	const candidates = [join(root, "daily-report.config.json"), join(root, "..", "daily-report.config.json")];
	return candidates.find((file) => existsSync(file)) ?? candidates[1];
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
function mirrorSharedSettings(options) {
	const file = fileConfigPath();
	let current = {};
	try {
		const parsed = JSON.parse(readFileSync(file, "utf-8"));
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) current = parsed;
	} catch {}
	const next = {
		...current,
		...sharedSettings(options)
	};
	if (JSON.stringify(current) === JSON.stringify(next)) return false;
	const temp = `${file}.tmp`;
	writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
	renameSync(temp, file);
	return true;
}
//#endregion
//#region src/directory.ts
/**
* 素材目录证据：把「今天新建（或修改）的文件、图片、文件夹」变成日报可归纳的证据。
*
* 这是 `includeDirectoryEvidence` 开关打开时新增的第二种参考来源，与 git 证据并列：
*   * 文本文件：读前 N 个字符作为摘录（不把整份大文件灌进提示词）；
*   * 图片：可选地用大模型视觉能力生成一句描述（结果按 路径+大小+mtime 缓存）；
*   * 文件夹：只记「今天新建了哪个目录」，作为归属线索。
*
* 这里不写日报、不做业务措辞——只负责「找得准」与「不撑爆上下文」。
* 一切失败都收敛成 `ok:false` 或一条 note，**绝不抛异常**：素材目录写错不该让
* 日报工具整个不可用。
*/
/** 不进入的目录名（版本库、依赖、构建缓存）。 */
const SKIP_DIRS = /* @__PURE__ */ new Set([
	"node_modules",
	".git",
	".svn",
	".hg",
	"__pycache__",
	".idea",
	".vscode",
	".cache",
	"dist",
	"build",
	".next"
]);
/** 视为文本的扩展名。 */
const TEXT_EXT = /* @__PURE__ */ new Set([
	".txt",
	".md",
	".markdown",
	".mdx",
	".log",
	".json",
	".jsonl",
	".jsonc",
	".csv",
	".tsv",
	".yml",
	".yaml",
	".xml",
	".html",
	".htm",
	".css",
	".scss",
	".less",
	".js",
	".mjs",
	".cjs",
	".jsx",
	".ts",
	".tsx",
	".py",
	".java",
	".kt",
	".go",
	".rb",
	".php",
	".cs",
	".c",
	".h",
	".cpp",
	".hpp",
	".rs",
	".swift",
	".sql",
	".sh",
	".ps1",
	".bat",
	".cmd",
	".ini",
	".conf",
	".toml",
	".env",
	".srt",
	".vue",
	".svelte"
]);
/** 视为图片的扩展名。 */
const IMAGE_EXT = /* @__PURE__ */ new Set([
	".png",
	".jpg",
	".jpeg",
	".webp",
	".gif",
	".bmp"
]);
/** 图片 MIME。 */
function imageMime(ext) {
	switch (ext) {
		case ".jpg":
		case ".jpeg": return "image/jpeg";
		case ".webp": return "image/webp";
		case ".gif": return "image/gif";
		case ".bmp": return "image/bmp";
		default: return "image/png";
	}
}
/** 把日期解析成当天本地时间窗口 `[start, end)` 的毫秒时间戳。 */
function dayWindow(date) {
	const matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
	if (!matched) return void 0;
	const year = Number(matched[1]);
	const month = Number(matched[2]);
	const day = Number(matched[3]);
	const start = new Date(year, month - 1, day, 0, 0, 0, 0);
	if (start.getFullYear() !== year || start.getMonth() !== month - 1 || start.getDate() !== day) return void 0;
	const end = new Date(year, month - 1, day, 0, 0, 0, 0);
	end.setDate(end.getDate() + 1);
	return [start.getTime(), end.getTime()];
}
/** 把毫秒时间戳渲染成本地 HH:mm。 */
function clock(ms) {
	const d = new Date(ms);
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
/** 判断一个绝对路径是否位于某个被排除目录之下（含自身）。 */
function isExcluded(path, excludes) {
	for (const exclude of excludes) {
		if (exclude.length === 0) continue;
		const normalized = exclude.endsWith(sep) ? exclude : `${exclude}${sep}`;
		if (path === exclude || path.startsWith(normalized)) return true;
	}
	return false;
}
/**
* 读一个文本文件的开头。
* @param file - 绝对路径。
* @param limit - 最多保留多少字符。
* @returns 文本摘录；读不了/太像二进制时返回 undefined（调用方会改成 other）。
*/
function readTextExcerpt(file, limit) {
	let bytes = 0;
	try {
		bytes = statSync(file).size;
	} catch {}
	if (bytes > 4194304) return {
		excerpt: "",
		bytes,
		binary: true,
		note: "文件过大（>4MB），未读取内容"
	};
	try {
		const buffer = readFileSync(file);
		const probe = buffer.subarray(0, Math.min(buffer.length, 4096));
		let nul = 0;
		for (const b of probe) if (b === 0) nul += 1;
		if (nul > 0) return {
			excerpt: "",
			bytes,
			binary: true,
			note: "看起来不是文本文件"
		};
		let text = buffer.toString("utf-8");
		if (text.includes("�")) {
			if ((text.match(/\uFFFD/g) ?? []).length / Math.max(text.length, 1) > .02) return {
				excerpt: "",
				bytes,
				binary: true,
				note: "编码无法识别，按二进制跳过"
			};
		}
		text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/[ \t]+/g, " ").trim();
		if (text.length > limit) text = `${text.slice(0, limit)}…`;
		return {
			excerpt: text,
			bytes
		};
	} catch (error) {
		return {
			excerpt: "",
			bytes,
			binary: true,
			note: `读文件失败：${error instanceof Error ? error.message : String(error)}`
		};
	}
}
/**
* 同步扫描素材目录（文本摘录在这里完成；图片描述需要异步，见
* {@link enrichDirectoryImages}）。
* @param options - 扫描选项。
* @returns 证据；任何异常都收敛成 `ok:false`。
*/
function scanDirectory(options) {
	const empty = {
		ok: false,
		dir: options.dir,
		date: options.date,
		match: options.match,
		total: 0,
		items: [],
		truncated: false
	};
	const dir = options.dir.trim();
	if (dir.length === 0) return {
		...empty,
		error: "未配置素材目录（请在 设置 → 日报 中选择）"
	};
	const window = dayWindow(options.date);
	if (window === void 0) return {
		...empty,
		error: `日期格式不对：${options.date}`
	};
	let rootStat;
	try {
		rootStat = statSync(dir);
	} catch {
		return {
			...empty,
			error: `素材目录不存在：${dir}`
		};
	}
	if (!rootStat.isDirectory()) return {
		...empty,
		error: `素材目录不是文件夹：${dir}`
	};
	const [start, end] = window;
	const excludes = options.excludePaths ?? [];
	const collected = [];
	const queue = [{
		dir,
		depth: 0
	}];
	while (queue.length > 0) {
		const current = queue.shift();
		let names;
		try {
			names = readdirSync(current.dir).sort((a, b) => a.localeCompare(b));
		} catch {
			continue;
		}
		for (const name of names) {
			const full = join(current.dir, name);
			if (isExcluded(full, excludes)) continue;
			let info;
			try {
				info = lstatSync(full);
			} catch {
				continue;
			}
			if (info.isSymbolicLink()) continue;
			const timeMs = options.match === "modified" ? info.mtimeMs : info.birthtimeMs > 0 ? info.birthtimeMs : info.mtimeMs;
			const hit = timeMs >= start && timeMs < end;
			if (info.isDirectory()) {
				if (SKIP_DIRS.has(name)) continue;
				if (hit) collected.push({
					path: full,
					rel: `${relative(dir, full).split(sep).join("/")}/`,
					name,
					kind: "folder",
					bytes: 0,
					time: clock(timeMs),
					timeMs
				});
				if (current.depth + 1 < options.maxDepth) queue.push({
					dir: full,
					depth: current.depth + 1
				});
				continue;
			}
			if (!info.isFile() || !hit) continue;
			const ext = extname(name).toLowerCase();
			if (IMAGE_EXT.has(ext)) collected.push({
				path: full,
				rel: relative(dir, full).split(sep).join("/"),
				name,
				kind: "image",
				bytes: info.size,
				time: clock(timeMs),
				timeMs
			});
			else if (TEXT_EXT.has(ext)) collected.push({
				path: full,
				rel: relative(dir, full).split(sep).join("/"),
				name,
				kind: "text",
				bytes: info.size,
				time: clock(timeMs),
				timeMs
			});
			else collected.push({
				path: full,
				rel: relative(dir, full).split(sep).join("/"),
				name,
				kind: "other",
				bytes: info.size,
				time: clock(timeMs),
				timeMs
			});
		}
	}
	collected.sort((a, b) => a.timeMs - b.timeMs || a.rel.localeCompare(b.rel));
	const total = collected.length;
	const all = collected.slice(0, options.maxFiles);
	const items = [];
	for (const item of all) if (item.kind === "text") {
		const read = readTextExcerpt(item.path, options.textChars);
		if (read.binary) items.push({
			...item,
			kind: "other",
			...read.note !== void 0 ? { note: read.note } : {}
		});
		else items.push({
			...item,
			excerpt: read.excerpt,
			bytes: read.bytes
		});
	} else if (item.kind === "other" && item.bytes > 0) {
		const read = readTextExcerpt(item.path, Math.min(options.textChars, 400));
		if (read.binary === void 0 && read.excerpt.length > 0) items.push({
			...item,
			kind: "text",
			excerpt: read.excerpt
		});
		else items.push(item);
	} else items.push(item);
	return {
		ok: true,
		dir,
		date: options.date,
		match: options.match,
		total,
		items,
		truncated: total > items.length
	};
}
/** 图片描述缓存：`~/.dsh/cache/daily-report/directory-images.json`。 */
function imageCacheFile() {
	return join(homedir(), ".dsh", "cache", "daily-report", "directory-images.json");
}
/** 读取缓存；损坏就当空缓存。 */
function loadImageCache() {
	try {
		const parsed = JSON.parse(readFileSync(imageCacheFile(), "utf-8"));
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
			const out = {};
			for (const [key, value] of Object.entries(parsed)) if (typeof value === "string") out[key] = value;
			return out;
		}
	} catch {}
	return {};
}
/** 写回缓存（失败忽略：缓存只是省钱优化）。 */
function saveImageCache(cache) {
	try {
		const file = imageCacheFile();
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(file, JSON.stringify(cache, null, 2), "utf-8");
	} catch {}
}
/** 从 OpenAI 兼容响应的 message.content 里取文本（可能是字符串或分段数组）。 */
function messageText(content) {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) return content.map((part) => {
		if (typeof part === "string") return part;
		if (part !== null && typeof part === "object") {
			const text = part.text;
			if (typeof text === "string") return text;
		}
		return "";
	}).join("");
	return "";
}
/**
* 用配置的大模型识别一张图片。
* @param llm - 大模型配置。
* @param file - 图片绝对路径。
* @returns 一句中文描述；调用失败时抛可读错误。
*/
async function describeImage(llm, file) {
	const ext = extname(file).toLowerCase();
	const data = readFileSync(file);
	const dataUrl = `data:${imageMime(ext)};base64,${data.toString("base64")}`;
	const response = await fetch(`${llm.baseUrl}/chat/completions`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${llm.apiKey}`
		},
		body: JSON.stringify({
			model: llm.model,
			temperature: .1,
			max_tokens: Math.min(llm.maxTokens, 400),
			messages: [{
				role: "system",
				content: "你是严谨的图片信息提取助手，只用中文输出简洁描述，从不编造图中没有的内容。"
			}, {
				role: "user",
				content: [{
					type: "text",
					text: "用中文简要描述这张图片中与工作相关的内容，优先摘录关键文字（标题、数字、结论）。不超过 120 字，只输出描述。"
				}, {
					type: "image_url",
					image_url: { url: dataUrl }
				}]
			}]
		}),
		signal: AbortSignal.timeout(llm.timeoutMs)
	});
	const text = await response.text();
	if (!response.ok) throw new Error(`图片识别返回 ${response.status}：${text.slice(0, 200)}`);
	let payload;
	try {
		payload = JSON.parse(text);
	} catch {
		throw new Error(`图片识别返回的不是 JSON：${text.slice(0, 120)}`);
	}
	const description = messageText(payload.choices?.[0]?.message?.content).replace(/\s+/g, " ").trim();
	if (description.length === 0) throw new Error("图片识别返回了空内容");
	return description.slice(0, 300);
}
/**
* 给扫描结果里的图片补上描述（必要时调视觉大模型，带磁盘缓存）。
*
* 只改传入的 evidence 对象（就地填 `description` / `note` / `notes`），不抛异常。
* @param evidence - {@link scanDirectory} 的结果。
* @param options - 同扫描选项（用 llm / readImages / maxImages）。
* @returns 同一个 evidence（便于链式调用）。
*/
async function enrichDirectoryImages(evidence, options) {
	if (!evidence.ok || !options.readImages || options.maxImages <= 0) return evidence;
	const llm = options.llm;
	if (llm === void 0 || llm.apiKey.length === 0) {
		evidence.notes = [...evidence.notes ?? [], "未配置大模型 API key，图片只列文件名（未识别内容）"];
		return evidence;
	}
	const cache = loadImageCache();
	let used = 0;
	let failed = 0;
	let changed = false;
	for (const item of evidence.items) {
		if (item.kind !== "image") continue;
		if (used >= options.maxImages) break;
		used += 1;
		let key;
		try {
			const info = statSync(item.path);
			key = createHash("sha1").update(`${item.path}|${info.size}|${info.mtimeMs}`).digest("hex");
		} catch {
			key = createHash("sha1").update(item.path).digest("hex");
		}
		const cached = cache[key];
		if (typeof cached === "string" && cached.length > 0) {
			item.description = cached;
			continue;
		}
		if (item.bytes > 8388608) {
			item.note = "图片过大（>8MB），未识别";
			continue;
		}
		try {
			const description = await describeImage(llm, item.path);
			item.description = description;
			cache[key] = description;
			changed = true;
		} catch (error) {
			failed += 1;
			item.note = `图片识别失败：${error instanceof Error ? error.message.slice(0, 160) : String(error)}`;
		}
	}
	if (changed) saveImageCache(cache);
	if (failed > 0) evidence.notes = [...evidence.notes ?? [], `${failed} 张图片识别失败，仅保留文件名`];
	return evidence;
}
/**
* 生效的素材目录列表：新数组优先，其次旧的单值 `directoryPath`；去空、去重。
* @param options - 含 directoryPaths / directoryPath 的配置。
* @returns 目录列表；空数组表示未配置。
*/
function directoryDirList(options) {
	const fromArray = (options.directoryPaths ?? []).map((dir) => dir.trim()).filter((dir) => dir.length > 0);
	if (fromArray.length > 0) return [...new Set(fromArray)];
	const legacy = (options.directoryPath ?? "").trim();
	return legacy.length > 0 ? [legacy] : [];
}
/**
* 逐个素材目录采集证据（多选目录）；每个目录独立扫描、独立识别图片。
* @param options - 生效配置。
* @param date - 目标日期。
* @returns 每个目录一条证据；目录不可用也各自返回 ok:false，由调用方决定如何展示。
*/
async function collectDirectoryEvidenceList(options, date) {
	const dirs = directoryDirList(options);
	const results = [];
	for (const dir of dirs) {
		const evidence = scanDirectory({
			dir,
			date,
			match: options.directoryMatch,
			maxDepth: options.directoryMaxDepth,
			maxFiles: options.directoryMaxFiles,
			textChars: options.directoryTextChars,
			readImages: options.directoryReadImages,
			maxImages: options.directoryMaxImages,
			llm: options.llm,
			excludePaths: [options.reportRoot]
		});
		if (evidence.ok) await enrichDirectoryImages(evidence, {
			readImages: options.directoryReadImages,
			maxImages: options.directoryMaxImages,
			llm: options.llm
		});
		results.push(evidence);
	}
	return results;
}
/** 证据文本的总长度软上限（再长会挤占模型上下文）。 */
const RENDER_MAX_CHARS = 14e3;
/**
* 把目录证据渲染成给模型看的文本块。
* @param evidence - 扫描 + 识别后的证据。
* @returns 文本块；不可用时也会给出原因（便于用户修目录）。
*/
function renderDirectoryEvidence(evidence) {
	const matchLabel = evidence.match === "modified" ? "修改（按修改时间）" : "新建（按创建时间）";
	if (!evidence.ok) return `📁 目录素材：不可用 —— ${evidence.error ?? "未知原因"}`;
	const header = `📁 目录素材：${evidence.dir} 在 ${evidence.date} ${matchLabel}的素材 ${evidence.total} 条${evidence.truncated ? `（仅列出最早的 ${evidence.items.length} 条，其余 ${evidence.total - evidence.items.length} 条未列）` : ""}`;
	const lines = [header];
	let used = header.length;
	for (const item of evidence.items) {
		const icon = item.kind === "folder" ? "📁" : item.kind === "image" ? "🖼" : item.kind === "text" ? "📄" : "📎";
		const size = item.kind === "folder" ? "" : `，${item.bytes} 字节`;
		let block = `${icon} ${item.rel}（${item.time}${size}）`;
		if (item.kind === "text" && item.excerpt !== void 0 && item.excerpt.length > 0) block += `\n    ${item.excerpt.replace(/\n/g, "\n    ")}`;
		if (item.kind === "image") block += item.description !== void 0 ? `\n    图片内容：${item.description}` : "";
		if (item.note !== void 0) block += `\n    （${item.note}）`;
		if (used + block.length > RENDER_MAX_CHARS) {
			lines.push(`…（还有 ${evidence.items.length - lines.length + 1} 条未展示，已超长截断）`);
			break;
		}
		lines.push(block);
		used += block.length + 1;
	}
	for (const note of evidence.notes ?? []) lines.push(`※ ${note}`);
	lines.push("（以上是素材原文/图片描述，仅作归纳依据：**不要把路径、文件名、截图里的技术细节写进日报**，要转成「模块 + 做什么 + 结果」。）");
	return lines.join("\n");
}
//#endregion
//#region src/daily.ts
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
/** 临时文件名计数器：同一进程内多次调用不能撞名。 */
let tempCounter = 0;
/** 标题行格式：`yyyy-mm-dd（标签）`，如 `2026-09-08（今日待办）`。 */
const TITLE_RE = /^\d{4}-\d{2}-\d{2}\s*[（(][^)）]*[)）]\s*$/;
/** 严格日期格式。 */
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** 条目行：以「序号.」或「序号、」开头。 */
const ITEM_RE = /^\d+\s*[.、]/;
/** 单条整行硬上限（超过直接拒绝，防止粘贴长文/堆栈）。 */
const ITEM_MAX_CHARS = 120;
/** 单条建议上限（超过仍写入，但返回精简提示）。 */
const ITEM_SOFT_CHARS = 60;
/**
* 技术过程细节黑名单：命中即拒绝，这些内容应放方案/执行结果文件。
*
* 放宽任何一条都会让「简短直观」约束在执行面失效。
*/
const ITEM_FORBIDDEN = [
	{
		re: /undefined array key/i,
		label: "PHP 报错原文"
	},
	{
		re: /stack trace|#\d+\s+\//i,
		label: "异常堆栈"
	},
	{
		re: /\.php[(:]|\.php$/i,
		label: "源码文件路径"
	},
	{
		re: /[A-Za-z]:\\|\/www\/|\/app\//,
		label: "绝对路径"
	},
	{
		re: /var_dump|print_r|trace:/i,
		label: "调试语句/trace"
	},
	{
		re: /\b(feat|fix|hotfix|chore|feature)[-_/]/i,
		label: "分支名/提交前缀"
	}
];
const WEEKDAYS = [
	"周日",
	"周一",
	"周二",
	"周三",
	"周四",
	"周五",
	"周六"
];
const pad2 = (value) => String(value).padStart(2, "0");
/**
* 把 Date 拆成日报用的展示字段。
*
* 用**本地时间**的 getFullYear/getMonth/getDate，不走 toISOString：
* 后者按 UTC 切日，东八区在 08:00 之前会把日期算成前一天。
* @param at - 时间点。
* @returns 日期、月份与中文星期。
*/
function dateParts(at) {
	return {
		date: `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}`,
		month: `${at.getFullYear()}-${pad2(at.getMonth() + 1)}`,
		weekday: WEEKDAYS[at.getDay()]
	};
}
/**
* 今天的日期。
* @param now - 可注入的当前时间，便于测试。
* @returns 今日的展示字段。
*/
function today(now = /* @__PURE__ */ new Date()) {
	return dateParts(now);
}
/**
* 校验 `work_date` 是不是一个真实存在的日期。
*
* 只测正则会把 `2026-13-45` 当合法值放过去，于是静默建出一个假目录。
* 这里额外回代 Date 的三个字段做一次往返比对。
* @param value - 待校验的日期串。
* @returns 合法返回 `yyyy-mm`，否则 undefined。
*/
function parseWorkDate(value) {
	const matched = DATE_RE.exec(value.trim());
	if (!matched) return void 0;
	const year = Number(matched[1]);
	const month = Number(matched[2]);
	const day = Number(matched[3]);
	const probe = new Date(year, month - 1, day);
	if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== day) return;
	return {
		date: value.trim(),
		month: `${matched[1]}-${matched[2]}`
	};
}
/**
* 日报文件路径：`{reportRoot}\{yyyy-mm}\{yyyy-mm-dd}-日报.txt`。
* @param reportRoot - 日报根目录。
* @param workDate - 已规范化的日期。
* @returns 目录与文件路径。
*/
function reportPaths(reportRoot, workDate) {
	const dir = join(reportRoot, workDate.month);
	return {
		dir,
		file: join(dir, `${workDate.date}-日报.txt`)
	};
}
/**
* 归一化正文：统一换行、剥首尾空白、把连续空行压成一个。
* @param content - 模型传入的原始正文。
* @returns 归一化后的正文。
*/
function normalizeContent(content) {
	return content.replace(/\r\n/g, "\n").trim().replace(/\n{3,}/g, "\n\n");
}
/**
* 日报「简短直观」硬校验：返回 errors（拒绝写入）与 softs（仅提示）。
* @param content - 已归一化的正文（可含标题行）。
* @param template - 自定义日报模板；给出时放行模板里的普通文字行（如自定义小标题）。
* @returns 校验结果，绝不抛异常。
*/
function lintDailyContent(content, template = "") {
	const errors = [];
	const softs = [];
	let itemIndex = 0;
	let titleCount = 0;
	const templateMatchers = templateLineMatchers(template);
	content.split("\n").forEach((raw, i) => {
		const line = raw.trim();
		if (!line) return;
		if (TITLE_RE.test(line)) {
			titleCount += 1;
			return;
		}
		if (templateMatchers.some((matcher) => matcher.test(line))) return;
		if (!ITEM_RE.test(line)) {
			errors.push(`第 ${i + 1} 行不是合规条目（需以「序号.」开头）：${line.slice(0, 20)}…`);
			return;
		}
		itemIndex += 1;
		if (line.length > 120) errors.push(`条目 ${itemIndex} 共 ${line.length} 字，超过硬上限 120 字，请精简`);
		for (const rule of ITEM_FORBIDDEN) if (rule.re.test(line)) errors.push(`条目 ${itemIndex} 含${rule.label}，请移除（细节放方案/执行结果文件）`);
		if (line.length > 60) softs.push(`条目 ${itemIndex} 共 ${line.length} 字（建议 ≤ 60 字）`);
	});
	return {
		errors,
		softs,
		itemCount: itemIndex,
		titleCount
	};
}
/** 自定义日报模板可用的占位符。 */
const REPORT_TEMPLATE_PLACEHOLDERS = [
	"date",
	"weekday",
	"previousDate",
	"previousItems",
	"newItems",
	"items"
];
const TEMPLATE_TOKEN_RE = /\{\{\s*([a-zA-Z][\w-]*)\s*\}\}/g;
const TEMPLATE_BLOCK_LINE_RE = /^\{\{\s*(?:items|previousItems|newItems)\s*\}\}$/;
const TEMPLATE_BLOCK_ANY_RE = /\{\{\s*(?:items|previousItems|newItems)\s*\}\}/;
/**
* 校验用户自定义的日报格式模板。
*
* 模板只约束「外壳」（标题、段落文字、顺序），条目行仍必须是
* `序号.【模块】-【事项】-【进度%，备注】`。模板不能为空，且必须包含 `{{items}}`。
* @param template - 设置页填的模板文本。
* @returns 错误文本；合法时返回 undefined。
*/
function validateReportTemplate(template) {
	const text = template.replace(/\r\n/g, "\n").trim();
	if (text.length === 0) return "模板不能为空；必须包含 {{items}} 占位符";
	const names = /* @__PURE__ */ new Set();
	for (const match of text.matchAll(TEMPLATE_TOKEN_RE)) names.add(match[1] ?? "");
	const allowed = new Set(REPORT_TEMPLATE_PLACEHOLDERS);
	const unknown = [...names].filter((name) => !allowed.has(name));
	if (unknown.length > 0) return `未知占位符：${unknown.map((name) => `{{${name}}}`).join("、")}`;
	if (!names.has("items")) return "模板必须包含 {{items}} 占位符";
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (TEMPLATE_BLOCK_ANY_RE.test(trimmed) && !TEMPLATE_BLOCK_LINE_RE.test(trimmed)) return "{{items}} / {{previousItems}} / {{newItems}} 必须各自单独占一行";
	}
	const firstLine = text.replace(/\{\{\s*date\s*\}\}/g, "2026-01-01").replace(/\{\{\s*previousDate\s*\}\}/g, "2025-12-31").replace(/\{\{\s*weekday\s*\}\}/g, "周四").split("\n").map((line) => line.trim()).find((line) => line.length > 0) ?? "";
	if (!TITLE_RE.test(firstLine)) return "模板第一行必须是日期标题，例如 {{date}}（今日待办）";
}
/** 把模板的普通文本行转成正则，供 lint 放行自定义标题/说明行。 */
function templateLineMatchers(template) {
	const text = template.replace(/\r\n/g, "\n").trim();
	if (text.length === 0) return [];
	const matchers = [];
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (line.length === 0 || TEMPLATE_BLOCK_LINE_RE.test(line)) continue;
		const pattern = line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\{\{\s*(?:date|previousDate)\s*\}\}/g, "\\d{4}-\\d{2}-\\d{2}").replace(/\{\{\s*weekday\s*\}\}/g, "(?:周|星期)[一二三四五六日天]").replace(/\{\{\s*[a-zA-Z][\w-]*\s*\}\}/g, ".*");
		try {
			matchers.push(new RegExp(`^${pattern}$`));
		} catch {}
	}
	return matchers;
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
function ensureTitle(content, workDate) {
	const firstLine = content.split("\n", 1)[0]?.trim() ?? "";
	if (TITLE_RE.test(firstLine)) return {
		body: content,
		autoTitled: false
	};
	return {
		body: `${workDate}（${DEFAULT_SEGMENT_LABEL}）\n${content}`,
		autoTitled: true
	};
}
/**
* 读取已有日报的末尾，用于「承继」判断。
* @param file - 日报文件路径。
* @returns 文件存在且可读时返回末尾片段，否则 undefined。
*/
function readReportTail(file) {
	if (!existsSync(file)) return void 0;
	try {
		const text = readFileSync(file, "utf-8").replace(/\r\n/g, "\n").trimEnd();
		return text.length > 3e3 ? `…\n${text.slice(-3e3)}` : text;
	} catch {
		return;
	}
}
/**
* 取末尾最后一个标题行，作为追加块的段归属参考。
* @param text - 已有文件内容（或它的末尾片段）。
* @returns 标题行文本，找不到返回 undefined。
*/
function lastTitleLine(text) {
	const lines = text.split("\n");
	for (let i = lines.length - 1; i >= 0; i -= 1) {
		const line = lines[i].trim();
		if (TITLE_RE.test(line)) return line;
	}
}
/** 自动补标题时用的段标签。 */
const DEFAULT_SEGMENT_LABEL = "今日待办";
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
const PERCENT_RE = /(?:<\s*|【\s*|（\s*|\()\s*(\d{1,3})\s*%/;
/**
* 备注里出现这些字样即视为「未完成」，即使进度写的是 100%。
* 与工具描述里的口径一致。
*/
const UNFINISHED_MARK_RE = /待定|待开发|需求有变|待确认|暂停|阻塞|未开发|未开始|待排期/;
/**
* 判断一行条目是否**未完成**。
* @param line - 已 trim 的条目行。
* @returns 未完成返回 true；行不是条目时也返回 false。
*/
function isPendingItem(line) {
	if (!ITEM_RE.test(line)) return false;
	const marked = UNFINISHED_MARK_RE.test(line);
	const matched = PERCENT_RE.exec(line);
	if (matched === null) return true;
	return Number(matched[1]) < 100 || marked;
}
/**
* 从已有文件里挑出「未完成事项」，作为承继清单。
*
* 解析失败（读不到、没条目）返回空数组——这是**提示**，不该阻断写入。
* @param text - 已有文件内容或末尾片段。
* @returns 需承继的条目行原文。
*/
function pendingItems(text) {
	const result = [];
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (isPendingItem(line)) result.push(line);
	}
	return result;
}
/**
* 把日报正文按标题行切成若干段。
*
* 标题行之前的散条目归到首段（`title` 为空串），这样不规范的旧文件也能解析，
* 而不是整份丢掉。
* @param text - 日报全文。
* @returns 分段列表。
*/
function parseSections(text) {
	const sections = [];
	let current;
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (!line) continue;
		if (TITLE_RE.test(line)) {
			const section = {
				title: line,
				date: DATE_RE.exec(line)?.[0],
				items: []
			};
			current = section;
			sections.push(section);
			continue;
		}
		if (ITEM_RE.test(line)) {
			let section = current;
			if (section === void 0) {
				section = {
					title: "",
					date: void 0,
					items: []
				};
				current = section;
				sections.push(section);
			}
			section.items.push(line);
		}
	}
	return sections;
}
/**
* 取「最后一天」那一段（即 `{当日}（今日待办）`），用于推导次日承继。
* @param text - 日报全文。
* @returns 最后一段；无内容时返回 undefined。
*/
function lastSection(text) {
	const all = parseSections(text);
	return all.length > 0 ? all[all.length - 1] : void 0;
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
function draftNextItems(items, startIndex = 1) {
	return items.map((line, index) => line.replace(/^\d+\s*[.、]/, `${startIndex + index}.`));
}
/**
* 生成「提交到平台」用的粘贴文本：两段原文，每条一个 `<p>`，尖括号转义。
*
* 这里只负责把**本地日报**转成可粘贴的 HTML 片段（每条一个 `<p>`，尖括号转义），
* 平台报送本身不经过本插件。
* @param text - 日报全文。
* @returns 带段小标题的粘贴文本。
*/
function submissionText(text) {
	const escape = (line) => line.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
	const sections = parseSections(text);
	if (sections.length === 0) return "";
	const last = sections[sections.length - 1];
	const previous = sections.length > 1 ? sections[sections.length - 2] : void 0;
	const block = (section, label) => {
		if (section === void 0) return `${label}：（无内容）`;
		const lines = [section.title, ...section.items].filter((line) => line.length > 0);
		return [`${label}：`, ...lines.map((line) => `<p>${escape(line)}</p>`)].join("\n");
	};
	return [
		block(previous, "keyItems（昨日进度）"),
		"",
		block(last, "todayFocus（今日待办）"),
		"",
		"risksAndHelp：（空）"
	].join("\n");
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
function softWarnings(body, itemSoftChars) {
	if (itemSoftChars === 60) return lintDailyContent(body).softs;
	const result = [];
	let itemIndex = 0;
	for (const raw of body.split("\n")) {
		const line = raw.trim();
		if (!line || TITLE_RE.test(line) || !ITEM_RE.test(line)) continue;
		itemIndex += 1;
		if (line.length > itemSoftChars) result.push(`条目 ${itemIndex} 共 ${line.length} 字（建议 ≤ ${itemSoftChars} 字）`);
	}
	return result;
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
function writeReport(reportRoot, workDate, body, append) {
	const { dir, file } = reportPaths(reportRoot, workDate);
	mkdirSync(dir, { recursive: true });
	const existed = existsSync(file);
	const appended = existed && append;
	if (appended) appendFileSync(file, `\n${body}\n`, "utf-8");
	else writeFileSync(file, `${body}\n`, "utf-8");
	return {
		file,
		month: workDate.month,
		existed,
		appended,
		chars: statSync(file).size
	};
}
/**
* 从日报根目录反推默认的 git 仓库。
*
* 从日报根目录往上的两级通常就是工作区（仓库根）。
* @param reportRoot - 日报根目录。
* @returns 候选仓库目录（不保证存在）。
*/
function resolveGitRepo(reportRoot) {
	return join(reportRoot, "..", "..");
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
function runGit(repo, args, timeoutMs) {
	const temp = join(tmpdir(), `daily-report-git-${process.pid}-${tempCounter += 1}.out`);
	let fd;
	try {
		fd = openSync(temp, "w+");
		execFileSync("git", [
			"-C",
			repo,
			...args
		], {
			timeout: timeoutMs,
			windowsHide: true,
			stdio: [
				"ignore",
				fd,
				"ignore"
			]
		});
		return readFileSync(temp, "utf-8");
	} catch (error) {
		throw error instanceof Error ? error : new Error(String(error));
	} finally {
		if (fd !== void 0) closeSync(fd);
		rmSync(temp, { force: true });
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
function topDirs(files) {
	const counter = /* @__PURE__ */ new Map();
	for (const file of files) {
		const parts = file.split("/");
		if (parts.length < 2) continue;
		const dir = parts.slice(0, 2).join("/");
		counter.set(dir, (counter.get(dir) ?? 0) + 1);
	}
	return [...counter.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([dir]) => dir);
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
function gitEvidence(reportRoot, date, options = {}) {
	const repo = (options.repo?.trim() ?? "") || resolveGitRepo(reportRoot);
	const maxCommits = Math.max(1, options.maxCommits ?? 40);
	const timeoutMs = options.timeoutMs ?? 15e3;
	const empty = {
		repo,
		date,
		ok: false,
		reason: void 0,
		total: 0,
		truncated: false,
		commits: [],
		author: void 0,
		filteredByAuthor: false,
		dirtyFiles: 0,
		text: ""
	};
	if (DATE_RE.exec(date) === null) return {
		...empty,
		reason: `日期格式非法：${date}`
	};
	if (!existsSync(join(repo, ".git"))) return {
		...empty,
		reason: `不是 git 仓库（找不到 ${join(repo, ".git")}）`
	};
	const author = resolveGitAuthor(repo, options.author, timeoutMs);
	const range = [`--since=${date} 00:00:00`, `--until=${date} 23:59:59`];
	const authorArg = author === void 0 ? [] : [`--author=${author}`];
	/** 一次调用取「元数据 + 文件」，共用同一套 range/author 参数，保证两边顺序一致。 */
	const runLog = (extra) => runGit(repo, [
		"log",
		...range,
		...authorArg,
		...extra
	], timeoutMs);
	let metaRaw;
	let filesRaw;
	let authorUsed = author;
	let filtered = author !== void 0;
	try {
		metaRaw = runLog(["--date=format:%H:%M", "--pretty=format:@@%h|%ad|%an|%s"]);
		filesRaw = runLog(["--name-only", "--pretty=format:@@%h"]);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			...empty,
			reason: `git log 执行失败：${message.split("\n")[0]}`
		};
	}
	if (filtered && metaRaw.trim().length === 0) try {
		metaRaw = runGit(repo, [
			"log",
			...range,
			"--date=format:%H:%M",
			"--pretty=format:@@%h|%ad|%an|%s"
		], timeoutMs);
		filesRaw = runGit(repo, [
			"log",
			...range,
			"--name-only",
			"--pretty=format:@@%h"
		], timeoutMs);
		authorUsed = void 0;
		filtered = false;
	} catch {}
	const filesByHash = indexFilesByCommit(filesRaw);
	const parsed = [];
	for (const line of metaRaw.split("\n")) {
		if (!line.startsWith("@@")) continue;
		const [hash, time, authorName, ...subjectParts] = line.slice(2).split("|");
		const commitHash = hash ?? "";
		parsed.push({
			commit: {
				hash: commitHash,
				time: time ?? "",
				author: authorName ?? "",
				subject: flattenSubject(subjectParts.join("|")),
				files: 0,
				dirs: []
			},
			files: filesByHash.get(commitHash) ?? []
		});
	}
	for (const entry of parsed) {
		entry.commit.files = entry.files.length;
		entry.commit.dirs = topDirs(entry.files);
	}
	const commits = parsed.map((entry) => entry.commit);
	const truncated = commits.length > maxCommits;
	const shown = truncated ? commits.slice(0, maxCommits) : commits;
	let dirtyFiles = 0;
	try {
		dirtyFiles = runGit(repo, ["status", "--short"], timeoutMs).split("\n").filter((line) => line.trim().length > 0).length;
	} catch {
		dirtyFiles = 0;
	}
	const evidence = {
		repo,
		date,
		ok: true,
		reason: void 0,
		total: commits.length,
		truncated,
		commits: shown,
		author: authorUsed,
		filteredByAuthor: filtered,
		dirtyFiles,
		text: ""
	};
	evidence.text = renderGitEvidence(evidence);
	return evidence;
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
function resolveGitAuthor(repo, explicit, timeoutMs) {
	const configured = explicit?.trim() ?? "";
	if (configured.length > 0) return configured;
	try {
		const email = runGit(repo, ["config", "user.email"], timeoutMs).trim();
		return email.length > 0 ? email : void 0;
	} catch {
		return;
	}
}
/**
* 生效的 git 仓库列表：新数组优先，其次旧单值，最后按 reportRoot 反推。
* @param options - 含 gitRepos / gitRepo / reportRoot 的配置。
* @returns 仓库目录列表（去空、去重）；至少返回一个候选（可能不存在）。
*/
function gitReposOf(options) {
	const list = (options.gitRepos ?? []).map((repo) => repo.trim()).filter((repo) => repo.length > 0);
	if (list.length > 0) return [...new Set(list)];
	const legacy = (options.gitRepo ?? "").trim();
	if (legacy.length > 0) return [legacy];
	return [resolveGitRepo(options.reportRoot)];
}
/**
* 对多个仓库分别取当天的 git 证据；一个仓库失败不影响其它仓库。
* @param reportRoot - 日报根目录（仅用于兜底反推，不在这里用）。
* @param date - 目标日期。
* @param options - 仓库列表与过滤参数。
* @returns 每个仓库一条证据（失败的仓库 ok:false）。
*/
function collectGitEvidences(reportRoot, date, options) {
	return (options.repos.length > 0 ? [...options.repos] : [resolveGitRepo(reportRoot)]).map((repo) => gitEvidence(reportRoot, date, {
		repo,
		author: options.author,
		maxCommits: options.maxCommits,
		timeoutMs: options.timeoutMs
	}));
}
/**
* 把多个仓库的 git 证据文本拼成一段（空文本会被跳过）。
* @param evidences - {@link collectGitEvidences} 的结果。
* @returns 拼接后的文本。
*/
function renderGitEvidences(evidences) {
	return evidences.map((evidence) => evidence.text).filter((text) => text.length > 0).join("\n\n");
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
function flattenSubject(subject, maxChars = 120) {
	const flat = subject.replace(/\s+/g, " ").trim();
	return flat.length > maxChars ? `${flat.slice(0, maxChars)}…` : flat;
}
/**
* 把 `git log --name-only --pretty=format:@@%h` 的输出索引成「hash → 文件列表」。
* @param raw - 该命令的原始输出。
* @returns 索引；同一 hash 多次出现时后者覆盖前者（正常不会发生）。
*/
function indexFilesByCommit(raw) {
	const index = /* @__PURE__ */ new Map();
	let current;
	for (const line of raw.split("\n")) {
		if (line.startsWith("@@")) {
			const hash = line.slice(2).trim();
			current = [];
			index.set(hash, current);
			continue;
		}
		const file = line.trim();
		if (file.length > 0) current?.push(file);
	}
	return index;
}
/**
* 求某个日期之前最近的工作日。
*
* 日报的"昨天"是**上一个工作日**：周一写日报时上一段应是上周五而不是周日。
* （只跳周末，不含法定节假日——本机没有节假日表。）
* @param date - 基准日期 `yyyy-mm-dd`。
* @returns 上一个工作日；日期非法时返回空串。
*/
function previousWorkdayOf(date) {
	const matched = DATE_RE.exec(date);
	if (matched === null) return "";
	const probe = new Date(Number(matched[1]), Number(matched[2]) - 1, Number(matched[3]));
	do
		probe.setDate(probe.getDate() - 1);
	while (probe.getDay() === 0 || probe.getDay() === 6);
	return dateParts(probe).date;
}
/**
* 求某个日期之后最近的工作日。
* @param date - 基准日期 `yyyy-mm-dd`。
* @returns 下一个工作日；日期非法时原样返回。
*/
function nextWorkdayOf(date) {
	const matched = DATE_RE.exec(date);
	if (matched === null) return date;
	const probe = new Date(Number(matched[1]), Number(matched[2]) - 1, Number(matched[3]));
	do
		probe.setDate(probe.getDate() + 1);
	while (probe.getDay() === 0 || probe.getDay() === 6);
	return dateParts(probe).date;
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
function draftPrompt(input) {
	const carried = input.ownItems.length > 0 ? input.ownItems.map((line) => `  ${line}`).join("\n") : "  （上一份没有未完成事项）";
	return [
		input.template !== void 0 && input.template.trim().length > 0 ? `你是资深研发，帮我把「${input.date}」的工作按下面的日报格式模板汇总成日报。` : `你是资深研发，帮我把「${input.date}」的工作汇总成日报的「今日待办」段落。`,
		"",
		"【条目模板】`序号.【模块】-【事项】-【进度%，备注】`",
		"真实样例（照这个长度与颗粒度写）：",
		"  4.【报表】-【项目及时率明细·补立项标注】-【100%，接口与导出已加标注】",
		"  5.【项目】-【项目详情订单完结字段补充】-【100%，已合并上线】",
		"  8.【报表】-【及时率明细参考金额回溯排查】-【100%，结论：历史月取最新值属原逻辑缺陷；归属规则待定】",
		"  3.【报表】-【现金流预测类型1改造方案】-【70%，方案重构，适配回款记录关联发票业务，待开发】",
		"",
		"【硬性要求】",
		`1. 每条只写「模块 + 做了什么 + 结果」，除进度与必要备注外不超过 ${input.itemSoftChars} 字（超过 120 字会被系统拒绝）。`,
		"2. 进度必须是百分比数字并带 `%`。提交里能看出已完成/已上线的写 100%；",
		"   带「待验证/待提交/重刷中/待 prod 执行/方案已定稿」等字样的，写实际进度（如 70%、90%）并说明卡在哪。",
		"3. **严禁**出现：分支名、`feat/fix/chore` 前缀、scope 括号、文件路径与文件名、报错原文、",
		"   堆栈、类名/方法名、绝对路径。要把它们**翻译成业务语言**，例如：",
		"   `fix(现金流预测): 明细导出文件名按格子命名` → `【报表】-【现金流预测明细导出文件名按格子命名】-【100%，已提交】`。",
		"4. 同一件事的多个提交要**合并成一条**，不要一个提交一条。",
		"5. 只依据我给的证据，不要编造不存在的工作；证据里看不出进度的，给一个合理判断。",
		"6. 下面是**昨日未完成**、今天仍继续的事项，请原样带入（可更新进度，不要改写措辞）：",
		carried,
		"",
		...input.sessionText !== void 0 && input.sessionText.length > 0 ? [
			"",
			"【今日 DSH 会话（原文摘录，仅作归纳依据）】",
			input.sessionText
		] : [],
		`【今日 git 提交（来自 ${input.repo}，技术语言，仅作归纳依据）】`,
		input.gitText.length > 0 ? input.gitText : "（当天没有提交记录）",
		...input.directoryText !== void 0 && input.directoryText.length > 0 ? [
			"",
			"【今日素材目录（文本摘录 / 图片描述，仅作归纳依据）】",
			input.directoryText
		] : [],
		"",
		"【输出格式】",
		...input.template !== void 0 && input.template.trim().length > 0 ? [
			"严格按下面的【日报格式模板】输出完整正文：把 {{...}} 占位符替换成真实内容；",
			"条目仍必须遵守上面的硬性要求；不要输出额外解释或代码块。",
			"",
			"【日报格式模板】",
			input.template.trim()
		] : ["只输出条目行本身，编号从 1 开始连续；**不要输出标题行、不要任何解释、不要代码块**。", "先排上面那些原样承继的未完成项，再接今天新增的。"]
	].join("\n");
}
/**
* 清掉模型爱加的包装：代码围栏、标题行、列表符号、解释性前后缀。
* @param text - 模型原始输出。
* @returns 只含条目行的数组。
*/
function parseDraftItems(text) {
	const result = [];
	for (const raw of text.split("\n")) {
		let line = raw.trim();
		if (line.length === 0) continue;
		if (line.startsWith("```")) continue;
		if (TITLE_RE.test(line)) continue;
		line = line.replace(/^[-*•]\s+/, "");
		if (!ITEM_RE.test(line)) continue;
		result.push(line);
	}
	return result;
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
async function draftDailyReport(options, input) {
	const { llm } = options;
	if (llm.apiKey.length === 0) throw new Error("未配置大模型 API key：请在 daily-report.config.json 的 llm.apiKey 里填，或设环境变量 DSH_DAILY_REPORT_API_KEY / DEEPSEEK_API_KEY。");
	const started = Date.now();
	const url = `${llm.baseUrl}/chat/completions`;
	let response;
	try {
		response = await fetch(url, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				authorization: `Bearer ${llm.apiKey}`
			},
			body: JSON.stringify({
				model: llm.model,
				temperature: llm.temperature,
				max_tokens: llm.maxTokens,
				messages: [{
					role: "system",
					content: input.template !== void 0 && input.template.trim().length > 0 ? "你是严谨的中文研发日报助手，只输出要求格式的日报正文，从不编造事实。" : "你是严谨的中文研发日报助手，只输出要求格式的条目行，从不编造事实。"
				}, {
					role: "user",
					content: draftPrompt({
						...input,
						itemSoftChars: options.itemSoftChars
					})
				}]
			}),
			signal: AbortSignal.timeout(llm.timeoutMs)
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`调用大模型失败（${url}）：${message}`);
	}
	const bodyText = await response.text();
	if (!response.ok) throw new Error(`大模型返回 ${response.status}：${bodyText.slice(0, 300)}`);
	let payload;
	try {
		payload = JSON.parse(bodyText);
	} catch {
		throw new Error(`大模型返回的不是 JSON：${bodyText.slice(0, 200)}`);
	}
	const raw = payload.choices?.[0]?.message?.content ?? "";
	if (raw.trim().length === 0) throw new Error("大模型返回了空内容。");
	const template = input.template?.trim() ?? "";
	let content;
	let items;
	if (template.length > 0) {
		const fenced = raw.replace(/\r\n/g, "\n").trim().replace(/^```[^\n]*\n/, "").replace(/\n```\s*$/, "").trim();
		const lines = fenced.split("\n");
		const titleIndex = lines.findIndex((line) => TITLE_RE.test(line.trim()));
		content = ensureTitle(normalizeContent(titleIndex > 0 ? lines.slice(titleIndex).join("\n") : fenced), input.date).body;
		items = parseDraftItems(content);
		if (items.length === 0) throw new Error(`模型输出里没有可用条目行。原始输出：${raw.slice(0, 200)}`);
	} else {
		items = parseDraftItems(raw);
		if (items.length === 0) throw new Error(`模型输出里没有可用条目行。原始输出：${raw.slice(0, 200)}`);
		content = `${input.date}（今日待办）\n${items.join("\n")}`;
	}
	const lint = template.length > 0 ? lintDailyContent(content, template) : lintDailyContent(content);
	return {
		content,
		raw,
		items,
		lint,
		durationMs: Date.now() - started,
		usage: payload.usage === void 0 ? void 0 : {
			prompt: payload.usage.prompt_tokens,
			completion: payload.usage.completion_tokens
		}
	};
}
/**
* 把 git 证据渲染成面向模型的文本。
*
* 文本里刻意**不给完整文件路径**（只给两段目录）：日报禁止技术细节，
* 但"改了哪个模块"恰恰是归纳条目最需要的信号。
* @param evidence - git 证据。
* @returns 文本块；无提交时返回空串。
*/
function renderGitEvidence(evidence) {
	if (!evidence.ok || evidence.commits.length === 0) return "";
	const lines = evidence.commits.map((commit) => {
		const dirs = commit.dirs.length > 0 ? `｜改动：${commit.dirs.join("、")}` : "";
		return `- ${commit.time} ${commit.subject}（${commit.files} 个文件${dirs}）`;
	});
	const scope = evidence.filteredByAuthor ? `（仅 ${evidence.author}）` : "（**含他人提交**，归纳时只挑自己参与的）";
	return [
		`🛠 git 证据：${evidence.repo} 在 ${evidence.date} 共 ${evidence.total} 次提交${scope}${evidence.truncated ? `，仅列出最近 ${evidence.commits.length} 条` : ""}${evidence.dirtyFiles > 0 ? `，另有 ${evidence.dirtyFiles} 个文件未提交` : ""}`,
		...lines,
		"（以上是技术语言，仅作归纳依据：**不要把分支名/scope/文件路径写进日报**，要转成「模块 + 做了什么 + 结果」。未提交的改动若属于当天工作，也应计入。）"
	].join("\n");
}
/**
* 组装弹窗与工具共用的全部数据。
* @param reportRoot - 日报根目录。
* @param workDate - 目标日期（已规范化）；不给则用今天。
* @param options - `now` 可注入当前时间（测试用）；`git` 可注入 git 选项以附带当天改动证据。
* @returns 弹窗所需现状。
*/
function reportOutline(reportRoot, workDate, options = {}) {
	const now = options.now ?? /* @__PURE__ */ new Date();
	const target = workDate ?? today(now);
	const paths = reportPaths(reportRoot, target);
	const exists = existsSync(paths.file);
	const existing = exists ? readFileSync(paths.file, "utf-8").replace(/\r\n/g, "\n").trimEnd() : "";
	const previousFile = latestReportBefore(reportRoot, target.date);
	const tail = previousFile === void 0 ? void 0 : readReportTail(previousFile);
	const previousSection = tail === void 0 ? void 0 : lastSection(tail);
	const candidates = previousSection === void 0 ? [] : pendingItems(previousSection.items.join("\n"));
	const git = options.git === void 0 ? void 0 : gitEvidence(reportRoot, target.date, options.git);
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
		git
	};
}
/**
* 求某个日期是星期几。
*
* 只用于历史/指定日期（今天走 `dateParts(new Date())`，不重复推导）。
* @param date - `yyyy-mm-dd`。
* @returns 中文星期；日期非法时返回空串。
*/
function weekdayOf(date) {
	const matched = DATE_RE.exec(date);
	if (!matched) return "";
	const probe = new Date(Number(matched[1]), Number(matched[2]) - 1, Number(matched[3]));
	return WEEKDAYS[probe.getDay()] ?? "";
}
/** 日报文件名（用于跨目录挑最新一份）。 */
const REPORT_FILE_RE = /^(\d{4}-\d{2}-\d{2})-日报\.txt$/;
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
function latestReportBefore(reportRoot, beforeDate) {
	let months;
	try {
		months = readdirSync(reportRoot);
	} catch {
		return;
	}
	let best;
	for (const month of months) {
		if (!/^\d{4}-\d{2}$/.test(month)) continue;
		let entries;
		try {
			entries = readdirSync(join(reportRoot, month));
		} catch {
			continue;
		}
		for (const entry of entries) {
			const matched = REPORT_FILE_RE.exec(entry);
			if (!matched) continue;
			const date = matched[1];
			if (beforeDate !== void 0 && date >= beforeDate) continue;
			const key = `${date}@${month}`;
			if (best === void 0 || key > best.key) best = {
				key,
				file: join(reportRoot, month, entry)
			};
		}
	}
	return best?.file;
}
//#endregion
export { submissionText as A, scanDirectory as B, pendingItems as C, reportOutline as D, renderGitEvidences as E, collectDirectoryEvidenceList as F, resolveDailyConfig as G, DEFAULT_REPORT_ROOT as H, dayWindow as I, directoryDirList as L, validateReportTemplate as M, weekdayOf as N, reportPaths as O, writeReport as P, enrichDirectoryImages as R, parseWorkDate as S, readReportTail as T, REPORT_ROOT_MISSING_ERROR as U, Config as V, mirrorSharedSettings as W, latestReportBefore as _, ITEM_SOFT_CHARS as a, normalizeContent as b, collectGitEvidences as c, draftNextItems as d, ensureTitle as f, lastTitleLine as g, lastSection as h, ITEM_RE as i, today as j, softWarnings as k, dateParts as l, isPendingItem as m, ITEM_FORBIDDEN as n, REPORT_FILE_RE as o, gitReposOf as p, ITEM_MAX_CHARS as r, TITLE_RE as s, DATE_RE as t, draftDailyReport as u, lintDailyContent as v, previousWorkdayOf as w, parseSections as x, nextWorkdayOf as y, renderDirectoryEvidence as z };

//# sourceMappingURL=shared-Choj-isg.js.map