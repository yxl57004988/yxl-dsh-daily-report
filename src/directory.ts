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
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { extname, join, relative, sep } from 'node:path'
import { createHash } from 'node:crypto'
import type { DailyOptions, LlmOptions } from './config.js'

/** 当日判定方式。 */
export type DirectoryMatch = 'created' | 'modified'

/** 扫描素材目录的选项。 */
export interface DirectoryScanOptions {
  /** 素材目录（绝对或相对路径）。 */
  dir: string
  /** 目标日期 yyyy-mm-dd（本地时区当天 00:00–24:00）。 */
  date: string
  /** 按创建时间还是修改时间判定「当日」。 */
  match: DirectoryMatch
  /** 递归层数，1 = 只看目录本身这一层。 */
  maxDepth: number
  /** 最多纳入多少条素材。 */
  maxFiles: number
  /** 每个文本文件最多摘录多少字符。 */
  textChars: number
  /** 是否识别图片内容。 */
  readImages: boolean
  /** 最多识别多少张图片。 */
  maxImages: number
  /** 图片识别用的大模型配置；缺省或没有 key 时只列图片文件名。 */
  llm?: LlmOptions
  /** 需要跳过的绝对路径（例如日报根目录本身，避免把日报当素材）。 */
  excludePaths?: readonly string[]
}

/** 一条素材。 */
export interface DirectoryItem {
  /** 绝对路径。 */
  path: string
  /** 相对素材目录的路径（用 / 分隔）。 */
  rel: string
  /** 文件/文件夹名。 */
  name: string
  /** 类型。 */
  kind: 'text' | 'image' | 'other' | 'folder'
  /** 字节数；文件夹为 0。 */
  bytes: number
  /** 命中当日的时刻（本地 HH:mm）。 */
  time: string
  /** 该时刻的毫秒时间戳（排序用）。 */
  timeMs: number
  /** 文本摘录（仅 text）。 */
  excerpt?: string
  /** 图片描述（仅 image，识别成功时）。 */
  description?: string
  /** 附加说明（例如：文件过大、二进制已跳过、识别失败）。 */
  note?: string
}

/** 一次目录扫描的结果。 */
export interface DirectoryEvidence {
  ok: boolean
  dir: string
  date: string
  match: DirectoryMatch
  /** 当日命中的素材总数（截断前）。 */
  total: number
  /** 纳入的素材（最多 maxFiles 条）。 */
  items: DirectoryItem[]
  /** 是否因 maxFiles 截断。 */
  truncated: boolean
  /** 扫描失败原因（目录不存在、没配置等）。 */
  error?: string
  /** 识别阶段的汇总提示。 */
  notes?: string[]
}

/** 不进入的目录名（版本库、依赖、构建缓存）。 */
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  '__pycache__',
  '.idea',
  '.vscode',
  '.cache',
  'dist',
  'build',
  '.next',
])

/** 视为文本的扩展名。 */
const TEXT_EXT = new Set([
  '.txt', '.md', '.markdown', '.mdx', '.log', '.json', '.jsonl', '.jsonc', '.csv', '.tsv',
  '.yml', '.yaml', '.xml', '.html', '.htm', '.css', '.scss', '.less',
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.py', '.java', '.kt', '.go', '.rb', '.php',
  '.cs', '.c', '.h', '.cpp', '.hpp', '.rs', '.swift', '.sql', '.sh', '.ps1', '.bat', '.cmd',
  '.ini', '.conf', '.toml', '.env', '.srt', '.vue', '.svelte',
])

/** 视为图片的扩展名。 */
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'])

/** 图片 MIME。 */
function imageMime(ext: string): string {
  switch (ext) {
    case '.jpg': case '.jpeg': return 'image/jpeg'
    case '.webp': return 'image/webp'
    case '.gif': return 'image/gif'
    case '.bmp': return 'image/bmp'
    default: return 'image/png'
  }
}

/** 把日期解析成当天本地时间窗口 `[start, end)` 的毫秒时间戳。 */
export function dayWindow(date: string): [number, number] | undefined {
  const matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!matched) return undefined
  const year = Number(matched[1])
  const month = Number(matched[2])
  const day = Number(matched[3])
  const start = new Date(year, month - 1, day, 0, 0, 0, 0)
  if (start.getFullYear() !== year || start.getMonth() !== month - 1 || start.getDate() !== day) return undefined
  const end = new Date(year, month - 1, day, 0, 0, 0, 0)
  end.setDate(end.getDate() + 1)
  return [start.getTime(), end.getTime()]
}

/** 把毫秒时间戳渲染成本地 HH:mm。 */
function clock(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** 判断一个绝对路径是否位于某个被排除目录之下（含自身）。 */
function isExcluded(path: string, excludes: readonly string[]): boolean {
  for (const exclude of excludes) {
    if (exclude.length === 0) continue
    const normalized = exclude.endsWith(sep) ? exclude : `${exclude}${sep}`
    if (path === exclude || path.startsWith(normalized)) return true
  }
  return false
}

/**
 * 读一个文本文件的开头。
 * @param file - 绝对路径。
 * @param limit - 最多保留多少字符。
 * @returns 文本摘录；读不了/太像二进制时返回 undefined（调用方会改成 other）。
 */
function readTextExcerpt(file: string, limit: number): { excerpt: string; bytes: number; binary?: boolean; note?: string } {
  let bytes = 0
  try { bytes = statSync(file).size } catch { /* 由下面的 readFileSync 兜底 */ }
  // 4MB 以上的文件不读内容：日报只需要线索，不需要把日志整个灌进提示词。
  if (bytes > 4 * 1024 * 1024) {
    return { excerpt: '', bytes, binary: true, note: '文件过大（>4MB），未读取内容' }
  }
  try {
    const buffer = readFileSync(file)
    const probe = buffer.subarray(0, Math.min(buffer.length, 4096))
    let nul = 0
    for (const b of probe) if (b === 0) nul += 1
    if (nul > 0) return { excerpt: '', bytes, binary: true, note: '看起来不是文本文件' }

    let text = buffer.toString('utf-8')
    if (text.includes('\uFFFD')) {
      const bad = (text.match(/\uFFFD/g) ?? []).length
      if (bad / Math.max(text.length, 1) > 0.02) {
        return { excerpt: '', bytes, binary: true, note: '编码无法识别，按二进制跳过' }
      }
    }
    // 把行尾、连续空白收敛一下：摘录是给模型看的，不是原文归档。
    text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/[ \t]+/g, ' ').trim()
    if (text.length > limit) text = `${text.slice(0, limit)}…`
    return { excerpt: text, bytes }
  } catch (error) {
    return { excerpt: '', bytes, binary: true, note: `读文件失败：${error instanceof Error ? error.message : String(error)}` }
  }
}

/**
 * 同步扫描素材目录（文本摘录在这里完成；图片描述需要异步，见
 * {@link enrichDirectoryImages}）。
 * @param options - 扫描选项。
 * @returns 证据；任何异常都收敛成 `ok:false`。
 */
export function scanDirectory(options: DirectoryScanOptions): DirectoryEvidence {
  const empty: DirectoryEvidence = {
    ok: false, dir: options.dir, date: options.date, match: options.match,
    total: 0, items: [], truncated: false,
  }
  const dir = options.dir.trim()
  if (dir.length === 0) return { ...empty, error: '未配置素材目录（请在 设置 → 日报 中选择）' }

  const window = dayWindow(options.date)
  if (window === undefined) return { ...empty, error: `日期格式不对：${options.date}` }

  let rootStat
  try { rootStat = statSync(dir) } catch { return { ...empty, error: `素材目录不存在：${dir}` } }
  if (!rootStat.isDirectory()) return { ...empty, error: `素材目录不是文件夹：${dir}` }

  const [start, end] = window
  const excludes = options.excludePaths ?? []
  const collected: DirectoryItem[] = []
  const queue: Array<{ dir: string; depth: number }> = [{ dir, depth: 0 }]

  while (queue.length > 0) {
    const current = queue.shift()!
    let names: string[]
    try { names = readdirSync(current.dir).sort((a, b) => a.localeCompare(b)) } catch { continue }

    for (const name of names) {
      const full = join(current.dir, name)
      if (isExcluded(full, excludes)) continue

      let info
      try { info = lstatSync(full) } catch { continue }
      if (info.isSymbolicLink()) continue

      const timeMs = options.match === 'modified'
        ? info.mtimeMs
        : (info.birthtimeMs > 0 ? info.birthtimeMs : info.mtimeMs)
      const hit = timeMs >= start && timeMs < end

      if (info.isDirectory()) {
        if (SKIP_DIRS.has(name)) continue
        if (hit) {
          collected.push({
            path: full, rel: `${relative(dir, full).split(sep).join('/')}/`, name,
            kind: 'folder', bytes: 0, time: clock(timeMs), timeMs,
          })
        }
        if (current.depth + 1 < options.maxDepth) {
          queue.push({ dir: full, depth: current.depth + 1 })
        }
        continue
      }

      if (!info.isFile() || !hit) continue
      const ext = extname(name).toLowerCase()
      if (IMAGE_EXT.has(ext)) {
        collected.push({
          path: full, rel: relative(dir, full).split(sep).join('/'), name,
          kind: 'image', bytes: info.size, time: clock(timeMs), timeMs,
        })
      } else if (TEXT_EXT.has(ext)) {
        collected.push({
          path: full, rel: relative(dir, full).split(sep).join('/'), name,
          kind: 'text', bytes: info.size, time: clock(timeMs), timeMs,
        })
      } else {
        collected.push({
          path: full, rel: relative(dir, full).split(sep).join('/'), name,
          kind: 'other', bytes: info.size, time: clock(timeMs), timeMs,
        })
      }
    }
  }

  collected.sort((a, b) => a.timeMs - b.timeMs || a.rel.localeCompare(b.rel))
  const total = collected.length
  const all = collected.slice(0, options.maxFiles)
  const items: DirectoryItem[] = []

  for (const item of all) {
    if (item.kind === 'text') {
      const read = readTextExcerpt(item.path, options.textChars)
      if (read.binary) {
        items.push({ ...item, kind: 'other', ...(read.note !== undefined ? { note: read.note } : {}) })
      } else {
        items.push({ ...item, excerpt: read.excerpt, bytes: read.bytes })
      }
    } else if (item.kind === 'other' && item.bytes > 0) {
      // 未知扩展名：可能是无扩展名的文本（README 之类）。试读一小段，不是就保持 other。
      const read = readTextExcerpt(item.path, Math.min(options.textChars, 400))
      if (read.binary === undefined && read.excerpt.length > 0) {
        items.push({ ...item, kind: 'text', excerpt: read.excerpt })
      } else {
        items.push(item)
      }
    } else {
      items.push(item)
    }
  }

  return { ok: true, dir, date: options.date, match: options.match, total, items, truncated: total > items.length }
}

/** 图片描述缓存：`~/.dsh/cache/daily-report/directory-images.json`。 */
function imageCacheFile(): string {
  return join(homedir(), '.dsh', 'cache', 'daily-report', 'directory-images.json')
}

/** 读取缓存；损坏就当空缓存。 */
function loadImageCache(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(imageCacheFile(), 'utf-8'))
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {}
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === 'string') out[key] = value
      }
      return out
    }
  } catch { /* 第一次运行/缓存损坏 */ }
  return {}
}

/** 写回缓存（失败忽略：缓存只是省钱优化）。 */
function saveImageCache(cache: Record<string, string>): void {
  try {
    const file = imageCacheFile()
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, JSON.stringify(cache, null, 2), 'utf-8')
  } catch { /* 忽略 */ }
}

/** 从 OpenAI 兼容响应的 message.content 里取文本（可能是字符串或分段数组）。 */
function messageText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part
        if (part !== null && typeof part === 'object') {
          const text = (part as { text?: unknown }).text
          if (typeof text === 'string') return text
        }
        return ''
      })
      .join('')
  }
  return ''
}

/**
 * 用配置的大模型识别一张图片。
 * @param llm - 大模型配置。
 * @param file - 图片绝对路径。
 * @returns 一句中文描述；调用失败时抛可读错误。
 */
async function describeImage(llm: LlmOptions, file: string): Promise<string> {
  const ext = extname(file).toLowerCase()
  const data = readFileSync(file)
  const dataUrl = `data:${imageMime(ext)};base64,${data.toString('base64')}`
  const response = await fetch(`${llm.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${llm.apiKey}` },
    body: JSON.stringify({
      model: llm.model,
      temperature: 0.1,
      max_tokens: Math.min(llm.maxTokens, 400),
      messages: [
        { role: 'system', content: '你是严谨的图片信息提取助手，只用中文输出简洁描述，从不编造图中没有的内容。' },
        {
          role: 'user',
          content: [
            { type: 'text', text: '用中文简要描述这张图片中与工作相关的内容，优先摘录关键文字（标题、数字、结论）。不超过 120 字，只输出描述。' },
            { type: 'image_url', image_url: { url: dataUrl } },
          ],
        },
      ],
    }),
    signal: AbortSignal.timeout(llm.timeoutMs),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`图片识别返回 ${response.status}：${text.slice(0, 200)}`)
  let payload: { choices?: Array<{ message?: { content?: unknown } }> }
  try { payload = JSON.parse(text) as typeof payload } catch {
    throw new Error(`图片识别返回的不是 JSON：${text.slice(0, 120)}`)
  }
  const description = messageText(payload.choices?.[0]?.message?.content).replace(/\s+/g, ' ').trim()
  if (description.length === 0) throw new Error('图片识别返回了空内容')
  return description.slice(0, 300)
}

/**
 * 给扫描结果里的图片补上描述（必要时调视觉大模型，带磁盘缓存）。
 *
 * 只改传入的 evidence 对象（就地填 `description` / `note` / `notes`），不抛异常。
 * @param evidence - {@link scanDirectory} 的结果。
 * @param options - 同扫描选项（用 llm / readImages / maxImages）。
 * @returns 同一个 evidence（便于链式调用）。
 */
export async function enrichDirectoryImages(
  evidence: DirectoryEvidence,
  options: Pick<DirectoryScanOptions, 'readImages' | 'maxImages' | 'llm'>,
): Promise<DirectoryEvidence> {
  if (!evidence.ok || !options.readImages || options.maxImages <= 0) return evidence
  const llm = options.llm
  if (llm === undefined || llm.apiKey.length === 0) {
    evidence.notes = [...(evidence.notes ?? []), '未配置大模型 API key，图片只列文件名（未识别内容）']
    return evidence
  }

  const cache = loadImageCache()
  let used = 0
  let failed = 0
  let changed = false
  for (const item of evidence.items) {
    if (item.kind !== 'image') continue
    if (used >= options.maxImages) break
    used += 1

    let key: string
    try {
      const info = statSync(item.path)
      key = createHash('sha1').update(`${item.path}|${info.size}|${info.mtimeMs}`).digest('hex')
    } catch {
      key = createHash('sha1').update(item.path).digest('hex')
    }
    const cached = cache[key]
    if (typeof cached === 'string' && cached.length > 0) {
      item.description = cached
      continue
    }
    if (item.bytes > 8 * 1024 * 1024) {
      item.note = '图片过大（>8MB），未识别'
      continue
    }
    try {
      const description = await describeImage(llm, item.path)
      item.description = description
      cache[key] = description
      changed = true
    } catch (error) {
      failed += 1
      item.note = `图片识别失败：${error instanceof Error ? error.message.slice(0, 160) : String(error)}`
    }
  }
  if (changed) saveImageCache(cache)
  if (failed > 0) evidence.notes = [...(evidence.notes ?? []), `${failed} 张图片识别失败，仅保留文件名`]
  return evidence
}

/**
 * 生效的素材目录列表：新数组优先，其次旧的单值 `directoryPath`；去空、去重。
 * @param options - 含 directoryPaths / directoryPath 的配置。
 * @returns 目录列表；空数组表示未配置。
 */
export function directoryDirList(options: Pick<DailyOptions, 'directoryPaths' | 'directoryPath'>): string[] {
  const fromArray = (options.directoryPaths ?? []).map((dir) => dir.trim()).filter((dir) => dir.length > 0)
  if (fromArray.length > 0) return [...new Set(fromArray)]
  const legacy = (options.directoryPath ?? '').trim()
  return legacy.length > 0 ? [legacy] : []
}

/**
 * 逐个素材目录采集证据（多选目录）；每个目录独立扫描、独立识别图片。
 * @param options - 生效配置。
 * @param date - 目标日期。
 * @returns 每个目录一条证据；目录不可用也各自返回 ok:false，由调用方决定如何展示。
 */
export async function collectDirectoryEvidenceList(options: DailyOptions, date: string): Promise<DirectoryEvidence[]> {
  const dirs = directoryDirList(options)
  const results: DirectoryEvidence[] = []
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
      excludePaths: [options.reportRoot],
    })
    if (evidence.ok) {
      await enrichDirectoryImages(evidence, {
        readImages: options.directoryReadImages,
        maxImages: options.directoryMaxImages,
        llm: options.llm,
      })
    }
    results.push(evidence)
  }
  return results
}

/** 证据文本的总长度软上限（再长会挤占模型上下文）。 */
const RENDER_MAX_CHARS = 14_000

/**
 * 把目录证据渲染成给模型看的文本块。
 * @param evidence - 扫描 + 识别后的证据。
 * @returns 文本块；不可用时也会给出原因（便于用户修目录）。
 */
export function renderDirectoryEvidence(evidence: DirectoryEvidence): string {
  const matchLabel = evidence.match === 'modified' ? '修改（按修改时间）' : '新建（按创建时间）'
  if (!evidence.ok) {
    return `📁 目录素材：不可用 —— ${evidence.error ?? '未知原因'}`
  }
  const header =
    `📁 目录素材：${evidence.dir} 在 ${evidence.date} ${matchLabel}的素材 ${evidence.total} 条` +
    `${evidence.truncated ? `（仅列出最早的 ${evidence.items.length} 条，其余 ${evidence.total - evidence.items.length} 条未列）` : ''}`

  const lines: string[] = [header]
  let used = header.length
  for (const item of evidence.items) {
    const icon = item.kind === 'folder' ? '📁' : item.kind === 'image' ? '🖼' : item.kind === 'text' ? '📄' : '📎'
    const size = item.kind === 'folder' ? '' : `，${item.bytes} 字节`
    let block = `${icon} ${item.rel}（${item.time}${size}）`
    if (item.kind === 'text' && item.excerpt !== undefined && item.excerpt.length > 0) {
      block += `\n    ${item.excerpt.replace(/\n/g, '\n    ')}`
    }
    if (item.kind === 'image') {
      block += item.description !== undefined ? `\n    图片内容：${item.description}` : ''
    }
    if (item.note !== undefined) block += `\n    （${item.note}）`
    if (used + block.length > RENDER_MAX_CHARS) {
      lines.push(`…（还有 ${evidence.items.length - lines.length + 1} 条未展示，已超长截断）`)
      break
    }
    lines.push(block)
    used += block.length + 1
  }

  for (const note of evidence.notes ?? []) lines.push(`※ ${note}`)
  lines.push('（以上是素材原文/图片描述，仅作归纳依据：**不要把路径、文件名、截图里的技术细节写进日报**，要转成「模块 + 做什么 + 结果」。）')
  return lines.join('\n')
}

/** 给 `draftPrompt` 用的一句中文「来源说明」。 */
export function directorySourceLabel(evidence: DirectoryEvidence): string {
  return evidence.match === 'modified' ? '按修改时间' : '按创建时间'
}
