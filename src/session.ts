/**
 * DSH 会话证据：把「勾选的会话」在目标日期当天的用户/助手消息摘出来，
 * 给日报归纳当参考来源（选项 3）。
 *
 * 为什么是会话而不是整份日志：日报只关心「做了什么 + 结果」；这里只取
 * `user/message` 与 `assistant/message` 的文本块，按事件时间筛到目标日期，
 * 并把每个会话压进一个字符预算，避免把整段历史灌进上下文。
 *
 * 依赖 host 的 `ctx.sessionPersistence`（只读句柄 `open(id, 'read')`）；
 * 没有该服务时返回 ok:false 的证据行，不抛异常 —— 会话素材只是可选来源。
 */
import { dayWindow } from './directory.js'

/** 一条从会话里摘出来的消息。 */
export interface SessionEvidenceMessage {
  role: 'user' | 'assistant'
  /** 本地时间 HH:mm。 */
  time: string
  text: string
}

/** 一个会话的证据。 */
export interface SessionEvidence {
  ok: boolean
  sessionId: string
  title: string | undefined
  cwd: string | undefined
  /** 目标日期当天命中的人/助手消息数（截断前）。 */
  messageCount: number
  /** 实际摘出来的消息（按原顺序）。 */
  messages: SessionEvidenceMessage[]
  /** 是否因为字符预算丢了内容。 */
  truncated: boolean
  /** 实际摘录的字符数。 */
  totalChars: number
  /** 读取失败原因。 */
  reason?: string
}

/** 会话存储服务的最小结构（避免为了类型只读引用整个 dsh-session-persistence 包）。 */
interface SessionPersistenceLike {
  open?: (id: string, access: 'read') => Promise<SessionHandleLike>
}

interface SessionHandleLike {
  header?: { id?: unknown; cwd?: unknown; createdAt?: unknown }
  read?: (offset?: number, length?: number) => Promise<{ events?: readonly unknown[] }>
  close?: () => Promise<void>
}

/** 从一个 message content（或直接字符串）里取 text block。 */
function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    const item = block as { type?: unknown; text?: unknown }
    if (item.type === 'text' && typeof item.text === 'string') parts.push(item.text)
    else if (item.type === 'image') parts.push('[图片]')
  }
  return parts.join('\n').trim()
}

/** 把消息压成一行：保留可读性，但别让换行/空格撑爆预算。 */
function flattenText(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n+/g, ' ').trim()
}

function clock(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 运行环境注入到 user/message 里的“伪用户消息”（系统提醒、审批策略、后台任务通知等）。
 * 它们不是人写的工作内容，日报归纳不需要 —— 留着还会把真正的用户诉求挤出预算。
 */
function isInjectedUserNotice(text: string): boolean {
  const trimmed = text.trimStart()
  if (trimmed.startsWith('<system-reminder>')) return true
  if (trimmed.startsWith('Current runtime context.')) return true
  if (trimmed.startsWith('Time sampled while preparing')) return true
  if (trimmed.startsWith('This is an automatically generated checkpoint')) return true
  if (trimmed.startsWith('This session has a fresh persistent PTC environment')) return true
  if (trimmed.startsWith('The following information describes your current session')) return true
  if (trimmed.startsWith('[model changed:')) return true
  if (trimmed.startsWith('The user changed the approval policy')) return true
  if (/^The (earlier|following) instructions from plugin:/.test(trimmed)) return true
  if (/^background job \S+ .* finished/i.test(trimmed)) return true
  return false
}

/**
 * 读一个会话在目标日期的消息证据。
 * @param persistence - `ctx.sessionPersistence`。
 * @param sessionId - 会话 id。
 * @param start - 目标日期本地 00:00 的毫秒时间戳。
 * @param end - 次日 00:00 的毫秒时间戳。
 * @param maxChars - 每个会话的摘录预算。
 * @returns 会话证据；任何失败都收敛成 `ok:false`，不抛异常。
 */
export async function readSessionEvidence(
  persistence: unknown,
  sessionId: string,
  start: number,
  end: number,
  maxChars: number,
): Promise<SessionEvidence> {
  const base: SessionEvidence = {
    ok: false,
    sessionId,
    title: undefined,
    cwd: undefined,
    messageCount: 0,
    messages: [],
    truncated: false,
    totalChars: 0,
  }

  const store = persistence as SessionPersistenceLike | undefined
  if (store === undefined || store === null || typeof store.open !== 'function') {
    return { ...base, reason: '当前环境没有 sessionPersistence 服务' }
  }

  let handle: SessionHandleLike
  try {
    handle = await store.open(sessionId, 'read')
  } catch (error) {
    return { ...base, reason: `打不开会话：${errorText(error)}` }
  }

  try {
    const header = handle.header ?? {}
    const cwd = typeof header.cwd === 'string' ? header.cwd : undefined
    let title: string | undefined
    const read = typeof handle.read === 'function' ? await handle.read() : { events: [] }
    const events = Array.isArray(read.events) ? read.events : []

    interface RawMessage { index: number; role: 'user' | 'assistant'; time: number; text: string }
    const raw: RawMessage[] = []

    for (let index = 0; index < events.length; index += 1) {
      const event = events[index]
      if (event === null || typeof event !== 'object') continue
      const record = event as { type?: unknown; time?: unknown; data?: unknown }
      const type = record.type

      // 标题事件不在模型表面（log-only），但会话列表里给人看的就是它。
      if (type === 'session/title') {
        const candidate = (record.data as { title?: unknown } | undefined)?.title
        if (typeof candidate === 'string' && candidate.trim().length > 0) title = candidate.trim()
        continue
      }
      if (type !== 'user/message' && type !== 'assistant/message') continue

      const time = typeof record.time === 'number' ? record.time : Number.NaN
      if (!Number.isFinite(time) || time < start || time >= end) continue

      const data = record.data as
        | { content?: unknown; message?: { content?: unknown } }
        | undefined
      const content = type === 'user/message'
        ? (data?.content ?? data?.message?.content)
        : (data?.message?.content ?? data?.content)
      const text = flattenText(contentText(content))
      if (text.length === 0) continue
      if (type === 'user/message' && isInjectedUserNotice(text)) continue

      raw.push({
        index,
        role: type === 'user/message' ? 'user' : 'assistant',
        time,
        text,
      })
    }

    const messageCount = raw.length
    if (messageCount === 0) {
      return { ...base, ok: true, title, cwd }
    }

    // 预算分配：先把用户消息（诉求/背景）都放进去（每条最多 300 字），
    // 再从最新的助手消息往前放（每条最多 800 字）——日报的产出看最后的结果。
    let remaining = Math.max(1, Math.floor(maxChars))
    let truncated = false
    const chosen: RawMessage[] = []

    for (const message of raw) {
      if (message.role !== 'user' || remaining <= 0) continue
      const budget = Math.min(200, remaining)
      let text = message.text
      if (text.length > budget) {
        text = `${text.slice(0, budget)}…`
        truncated = true
      }
      chosen.push({ ...message, text })
      remaining -= text.length
    }
    for (let i = raw.length - 1; i >= 0 && remaining > 0; i -= 1) {
      const message = raw[i]!
      if (message.role !== 'assistant') continue
      const budget = Math.min(600, remaining)
      let text = message.text
      if (text.length > budget) {
        text = `${text.slice(0, budget)}…`
        truncated = true
      }
      chosen.push({ ...message, text })
      remaining -= text.length
    }

    chosen.sort((a, b) => a.index - b.index)
    const messages: SessionEvidenceMessage[] = chosen.map((message) => ({
      role: message.role,
      time: clock(message.time),
      text: message.text,
    }))
    const totalChars = chosen.reduce((sum, message) => sum + message.text.length, 0)

    return {
      ok: true,
      sessionId,
      title,
      cwd,
      messageCount,
      messages,
      truncated,
      totalChars,
    }
  } catch (error) {
    return { ...base, reason: `读取会话失败：${errorText(error)}` }
  } finally {
    try { await handle.close?.() } catch { /* 只读句柄关闭失败可忽略 */ }
  }
}

/**
 * 读取一批勾选会话的证据。
 * @param persistence - `ctx.sessionPersistence`。
 * @param options - 会话 id 列表、目标日期、每会话字符预算。
 * @returns 每个会话一条证据（保持输入顺序）。
 */
export async function collectSessionEvidence(
  persistence: unknown,
  options: { sessionIds: readonly string[]; date: string; maxChars: number },
): Promise<SessionEvidence[]> {
  const ids = [...new Set(options.sessionIds.map((id) => id.trim()).filter((id) => id.length > 0))]
  const window = dayWindow(options.date)
  if (window === undefined) {
    return ids.map((sessionId) => ({
      ok: false,
      sessionId,
      title: undefined,
      cwd: undefined,
      messageCount: 0,
      messages: [],
      truncated: false,
      totalChars: 0,
      reason: `日期格式非法：${options.date}`,
    }))
  }
  const results: SessionEvidence[] = []
  for (const id of ids) {
    results.push(await readSessionEvidence(persistence, id, window[0], window[1], options.maxChars))
  }
  return results
}

/** `ctx.workspaceRegistry` 的最小结构（只读用）。 */
export interface WorkspaceRegistryLike {
  list?: () => readonly WorkspaceLike[]
}

interface WorkspaceLike {
  id?: unknown
  title?: unknown
  sessionIds?: readonly unknown[]
  getSessionHeaders?: () => readonly unknown[]
}

/**
 * 按「工作区」采集会话证据：勾选工作区后，自动取这些工作区在目标日期
 * 有用户/助手消息的会话，不需要逐会话勾选。
 * @param workspaceRegistry - `ctx.workspaceRegistry`。
 * @param persistence - `ctx.sessionPersistence`。
 * @param options - 选中的工作区 id、目标日期、每会话字符预算、最多纳入会话数。
 * @returns 有消息的会话证据（按读取顺序，受 maxSessions 限制）。
 */
export async function collectWorkspaceSessionEvidence(
  workspaceRegistry: unknown,
  persistence: unknown,
  options: { workspaceIds: readonly string[]; date: string; maxChars: number; maxSessions: number },
): Promise<SessionEvidence[]> {
  const ids = new Set(options.workspaceIds.map((id) => id.trim()).filter((id) => id.length > 0))
  if (ids.size === 0) return []

  const window = dayWindow(options.date)
  if (window === undefined) return []

  const registry = workspaceRegistry as WorkspaceRegistryLike | undefined
  if (registry === undefined || registry === null || typeof registry.list !== 'function') {
    return []
  }

  let workspaces: readonly WorkspaceLike[]
  try {
    workspaces = registry.list()
  } catch {
    return []
  }

  const seen = new Set<string>()
  const candidates: string[] = []
  for (const workspace of workspaces) {
    if (!workspace || typeof workspace !== 'object') continue
    if (!ids.has(String(workspace.id ?? ''))) continue
    const sessionIds = Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []
    let headers: readonly unknown[] = []
    try {
      headers = typeof workspace.getSessionHeaders === 'function' ? workspace.getSessionHeaders() : []
    } catch {
      headers = []
    }
    const headerById = new Map<string, { origin?: unknown; createdAt?: unknown }>()
    for (const raw of headers) {
      if (raw === null || typeof raw !== 'object') continue
      const header = raw as { id?: unknown; origin?: unknown; createdAt?: unknown }
      headerById.set(String(header.id ?? ''), header)
    }
    for (const rawId of sessionIds) {
      const sessionId = String(rawId ?? '')
      if (sessionId.length === 0 || seen.has(sessionId)) continue
      seen.add(sessionId)
      const header = headerById.get(sessionId)
      // 子代理会话不是人写的日报素材。
      if (header?.origin === 'subagent') continue
      // 目标日期结束后才创建的会话，不可能有当天的消息。
      if (typeof header?.createdAt === 'number' && header.createdAt >= window[1]) continue
      candidates.push(sessionId)
    }
  }

  const maxSessions = Math.max(1, Math.floor(options.maxSessions))
  const results: SessionEvidence[] = []
  for (const sessionId of candidates) {
    const evidence = await readSessionEvidence(persistence, sessionId, window[0], window[1], options.maxChars)
    if (evidence.ok && evidence.messageCount > 0) {
      results.push(evidence)
    }
    if (results.length >= maxSessions) break
  }
  return results
}

/**
 * 把会话证据渲染成给模型看的文本块。
 * @param evidences - 会话证据列表。
 * @param date - 目标日期。
 * @returns 文本块；没有可用内容时也给出简短的计数说明。
 */
export function renderSessionEvidence(evidences: readonly SessionEvidence[], date: string): string {
  if (evidences.length === 0) return ''
  const usable = evidences.filter((evidence) => evidence.ok && evidence.messageCount > 0)
  const empty = evidences.filter((evidence) => evidence.ok && evidence.messageCount === 0)
  const failed = evidences.filter((evidence) => !evidence.ok)

  const lines: string[] = []
  lines.push(
    `💬 会话素材：${usable.length} 个 DSH 会话在 ${date} 有消息` +
    `${empty.length > 0 ? `，${empty.length} 个当天没有消息` : ''}` +
    `${failed.length > 0 ? `，${failed.length} 个读取失败` : ''}`,
  )

  for (const evidence of usable) {
    const name = evidence.title ?? '（无标题会话）'
    const first = evidence.messages[0]?.time ?? ''
    const last = evidence.messages[evidence.messages.length - 1]?.time ?? ''
    lines.push(
      `💬 「${name}」（${evidence.sessionId.slice(0, 8)}）${first}–${last}，${evidence.messageCount} 条消息` +
      `${evidence.truncated ? '，摘录已截断' : ''}`,
    )
    for (const message of evidence.messages) {
      lines.push(`   ${message.role === 'user' ? '用户' : '助手'} [${message.time}]：${message.text}`)
    }
  }
  for (const evidence of failed) {
    lines.push(`※ 会话 ${evidence.sessionId.slice(0, 8)} 读取失败：${evidence.reason ?? '未知原因'}`)
  }
  if (usable.length > 0) {
    lines.push('（以上是 DSH 会话原文摘录，仅作归纳依据：不要照抄路径或技术细节，要转成「模块 + 做了什么 + 结果」。）')
  }
  return lines.join('\n')
}

/**
 * 把会话证据变成可直接塞进 `daily_report` 取证回执的文本块。
 * @param persistence - `ctx.sessionPersistence`（可为 undefined）。
 * @param options - 勾选的会话、目标日期、每会话预算。
 * @returns 以两个换行开头的文本块；没有勾选会话时返回空串。
 */
export async function sessionBlockText(
  persistence: unknown,
  options: { sessionIds: readonly string[]; date: string; maxChars: number },
): Promise<string> {
  if (options.sessionIds.length === 0) return ''
  const evidences = await collectSessionEvidence(persistence, options)
  const text = renderSessionEvidence(evidences, options.date)
  return text.length > 0 ? `\n\n${text}` : ''
}
