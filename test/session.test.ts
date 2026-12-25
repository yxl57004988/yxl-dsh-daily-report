import { describe, expect, it } from 'vitest'
import {
  collectSessionEvidence,
  collectWorkspaceSessionEvidence,
  renderSessionEvidence,
  sessionBlockText,
} from '../src/session.js'

/** 本地某天某个时刻的时间戳。 */
function at(date: string, time: string): number {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number]
  const [hour, minute] = time.split(':').map(Number) as [number, number]
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime()
}

interface FakeSession {
  title?: string
  cwd?: string
  events: Array<{ type: string; time: number; data: unknown }>
}

/** 最小假 sessionPersistence：只实现 open(id, 'read')。 */
function fakePersistence(sessions: Record<string, FakeSession>) {
  return {
    async open(id: string, access: string) {
      if (access !== 'read') throw new Error('仅支持只读')
      const session = sessions[id]
      if (session === undefined) throw new Error(`会话不存在：${id}`)
      const events = [
        ...(session.title === undefined ? [] : [{ type: 'session/title', time: 0, data: { title: session.title } }]),
        ...session.events,
      ]
      return {
        header: { id, cwd: session.cwd },
        async read() { return { events } },
        async close() {},
      }
    },
  }
}

const DAY = '2026-12-25'
const PREVIOUS = '2026-12-24'

describe('会话证据（DSH 会话）', () => {
  it('只取目标日期当天的用户/助手消息，带标题；别的日期不参与', async () => {
    const persistence = fakePersistence({
      'session-a': {
        title: '修复导出问题',
        cwd: 'D:\\repo',
        events: [
          { type: 'user/message', time: at(PREVIOUS, '10:00'), data: { content: [{ type: 'text', text: '昨天的旧消息' }] } },
          { type: 'user/message', time: at(DAY, '09:01'), data: { content: [{ type: 'text', text: '帮我修导出' }] } },
          { type: 'user/message', time: at(DAY, '09:02'), data: { content: [{ type: 'text', text: '<system-reminder>环境注入的提醒不算工作内容</system-reminder>' }] } },
          { type: 'user/message', time: at(DAY, '09:03'), data: { content: [{ type: 'text', text: 'Current runtime context. This snapshot supersedes earlier snapshots.' }] } },
          { type: 'user/message', time: at(DAY, '09:04'), data: { content: [{ type: 'text', text: 'Time sampled while preparing turn 1, step 1: 2026-12-25T09:00:00+08:00' }] } },
          { type: 'assistant/message', time: at(DAY, '09:05'), data: { message: { content: [{ type: 'text', text: '已修复导出并补了测试' }] } } },
          { type: 'tool/result', time: at(DAY, '09:06'), data: { content: '工具结果不该被当作消息' } },
        ],
      },
    })

    const evidences = await collectSessionEvidence(persistence, {
      sessionIds: ['session-a'],
      date: DAY,
      maxChars: 3000,
    })
    expect(evidences).toHaveLength(1)
    const evidence = evidences[0]!
    expect(evidence.ok).toBe(true)
    expect(evidence.title).toBe('修复导出问题')
    expect(evidence.messageCount).toBe(2)
    expect(evidence.messages.map((message) => message.role)).toEqual(['user', 'assistant'])
    expect(evidence.messages[0]?.text).toContain('帮我修导出')
    expect(evidence.messages[1]?.text).toContain('已修复导出')
    expect(JSON.stringify(evidence)).not.toContain('昨天的旧消息')
    expect(JSON.stringify(evidence)).not.toContain('环境注入的提醒')
    expect(JSON.stringify(evidence)).not.toContain('工具结果')

    const text = renderSessionEvidence(evidences, DAY)
    expect(text).toContain('修复导出问题')
    expect(text).toContain('用户 [09:01]')
    expect(text).toContain('助手 [09:05]')
    expect(text).toContain('仅作归纳依据')
  })

  it('调用方用历史日期时，取的是那一天的消息（历史日报补充）', async () => {
    const persistence = fakePersistence({
      'session-old': {
        events: [
          { type: 'user/message', time: at(PREVIOUS, '11:00'), data: { content: [{ type: 'text', text: '昨天的请求' }] } },
          { type: 'user/message', time: at(DAY, '09:00'), data: { content: [{ type: 'text', text: '今天的请求' }] } },
        ],
      },
    })
    const yesterday = await collectSessionEvidence(persistence, {
      sessionIds: ['session-old'], date: PREVIOUS, maxChars: 3000,
    })
    expect(yesterday[0]?.messages.map((message) => message.text)).toEqual(['昨天的请求'])

    const today = await collectSessionEvidence(persistence, {
      sessionIds: ['session-old'], date: DAY, maxChars: 3000,
    })
    expect(today[0]?.messages.map((message) => message.text)).toEqual(['今天的请求'])
  })

  it('当天没有消息 → ok:true / messageCount 0；读取失败 → ok:false 且有原因', async () => {
    const persistence = fakePersistence({
      'session-empty': { events: [] },
    })
    const empty = await collectSessionEvidence(persistence, {
      sessionIds: ['session-empty', 'missing-session'], date: DAY, maxChars: 3000,
    })
    expect(empty[0]?.ok).toBe(true)
    expect(empty[0]?.messageCount).toBe(0)
    expect(empty[1]?.ok).toBe(false)
    expect(empty[1]?.reason).toContain('打不开会话')

    const text = renderSessionEvidence(empty, DAY)
    expect(text).toContain('1 个读取失败')
  })

  it('没有 sessionPersistence 服务时返回 ok:false，不抛异常', async () => {
    const evidences = await collectSessionEvidence(undefined, {
      sessionIds: ['session-a'], date: DAY, maxChars: 3000,
    })
    expect(evidences[0]?.ok).toBe(false)
    expect(evidences[0]?.reason).toContain('sessionPersistence')
  })

  it('超出字符预算时截断，并把 truncated 标出来', async () => {
    const persistence = fakePersistence({
      'session-long': {
        events: [
          { type: 'user/message', time: at(DAY, '09:00'), data: { content: [{ type: 'text', text: '长'.repeat(500) }] } },
          { type: 'assistant/message', time: at(DAY, '09:01'), data: { message: { content: [{ type: 'text', text: '答'.repeat(500) }] } } },
        ],
      },
    })
    const evidences = await collectSessionEvidence(persistence, {
      sessionIds: ['session-long'], date: DAY, maxChars: 100,
    })
    expect(evidences[0]?.ok).toBe(true)
    expect(evidences[0]?.truncated).toBe(true)
    expect(evidences[0]?.totalChars).toBeLessThanOrEqual(101)
  })

  it('sessionBlockText：没有勾选会话时返回空串', async () => {
    expect(await sessionBlockText(undefined, { sessionIds: [], date: DAY, maxChars: 3000 })).toBe('')
  })

  it('按工作区自动选会话：只取选中工作区、排除 subagent、只留有目标日期消息的会话', async () => {
    const persistence = fakePersistence({
      's-a': { title: '工作区A当天会话', events: [{ type: 'user/message', time: at(DAY, '09:00'), data: { content: 'A 当天工作' } }] },
      's-b': { title: '工作区A旧会话当天续聊', events: [{ type: 'user/message', time: at(DAY, '10:00'), data: { content: 'B 当天也聊了' } }] },
      's-sub': { title: '子代理', events: [{ type: 'user/message', time: at(DAY, '09:30'), data: { content: '子代理内容' } }] },
      's-other': { title: '其他工作区', events: [{ type: 'user/message', time: at(DAY, '11:00'), data: { content: '不应出现' } }] },
    })
    const registry = {
      list: () => [
        {
          id: 'w-a',
          title: '工作区A',
          path: 'D:\\a',
          sessionIds: ['s-a', 's-b', 's-sub'],
          getSessionHeaders: () => [
            { id: 's-a', createdAt: at(PREVIOUS, '08:00') },
            { id: 's-b', createdAt: at(PREVIOUS, '08:00') },
            { id: 's-sub', createdAt: at(PREVIOUS, '08:00'), origin: 'subagent' },
          ],
        },
        {
          id: 'w-b',
          title: '工作区B',
          path: 'D:\\b',
          sessionIds: ['s-other'],
          getSessionHeaders: () => [{ id: 's-other', createdAt: at(PREVIOUS, '08:00') }],
        },
      ],
    }
    const evidences = await collectWorkspaceSessionEvidence(registry, persistence, {
      workspaceIds: ['w-a'], date: DAY, maxChars: 3000, maxSessions: 8,
    })
    expect(evidences.map((evidence) => evidence.sessionId)).toEqual(['s-a', 's-b'])
    expect(JSON.stringify(evidences)).not.toContain('子代理内容')
    expect(JSON.stringify(evidences)).not.toContain('不应出现')
    // 该工作区有消息的会话被纳入；标题也随之带上。
    expect(evidences[0]?.title).toBe('工作区A当天会话')
  })

  it('按工作区自动选会话：maxSessions 限制数量；空选择或缺少 registry 返回空数组', async () => {
    const persistence = fakePersistence({
      's-1': { events: [{ type: 'user/message', time: at(DAY, '09:00'), data: { content: '一' } }] },
      's-2': { events: [{ type: 'user/message', time: at(DAY, '09:01'), data: { content: '二' } }] },
    })
    const registry = {
      list: () => [{
        id: 'w-a', title: 'A', sessionIds: ['s-1', 's-2'],
        getSessionHeaders: () => [{ id: 's-1' }, { id: 's-2' }],
      }],
    }
    const limited = await collectWorkspaceSessionEvidence(registry, persistence, {
      workspaceIds: ['w-a'], date: DAY, maxChars: 3000, maxSessions: 1,
    })
    expect(limited.map((evidence) => evidence.sessionId)).toEqual(['s-1'])
    expect(await collectWorkspaceSessionEvidence(registry, persistence, {
      workspaceIds: ['w-none'], date: DAY, maxChars: 3000, maxSessions: 8,
    })).toEqual([])
    expect(await collectWorkspaceSessionEvidence(undefined, persistence, {
      workspaceIds: ['w-a'], date: DAY, maxChars: 3000, maxSessions: 8,
    })).toEqual([])
  })
})
