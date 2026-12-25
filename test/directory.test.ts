import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { dayWindow, enrichDirectoryImages, renderDirectoryEvidence, scanDirectory, type DirectoryEvidence } from '../src/directory.js'
import { draftPrompt } from '../src/daily.js'
import type { LlmOptions } from '../src/config.js'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'daily-dir-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

function setTime(file: string, at: Date): void {
  utimesSync(file, at, at)
}

function today(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

const baseScan = {
  match: 'modified' as const,
  maxDepth: 3,
  maxFiles: 40,
  textChars: 800,
  readImages: false,
  maxImages: 6,
}

describe('dayWindow', () => {
  it('给出本地 00:00 到次日 00:00 的半开区间', () => {
    const window = dayWindow('2026-10-09')
    expect(window).toBeDefined()
    expect(window![1] - window![0]).toBe(24 * 60 * 60 * 1000)
    expect(new Date(window![0]).getDate()).toBe(9)
  })

  it('拒绝不存在的日期', () => {
    expect(dayWindow('2026-13-01')).toBeUndefined()
  })
})

describe('scanDirectory', () => {
  it('按修改时间只挑当天的文件，读文本摘录，递归子目录', () => {
    const root = tempDir()
    const day = '2026-10-09'
    const at = new Date(2026, 9, 9, 10, 30)

    writeFileSync(join(root, 'notes.md'), '# 今天\n完成了导出改造，并补了 3 个用例')
    setTime(join(root, 'notes.md'), at)
    writeFileSync(join(root, 'old.txt'), '昨天的旧内容')
    setTime(join(root, 'old.txt'), new Date(2026, 9, 8, 10, 0))

    mkdirSync(join(root, 'sub'))
    writeFileSync(join(root, 'sub', 'shot.txt'), '子目录里的当天文本')
    setTime(join(root, 'sub', 'shot.txt'), at)

    // 依赖目录要跳过，哪怕里面的文件是今天改的。
    mkdirSync(join(root, 'node_modules'))
    writeFileSync(join(root, 'node_modules', 'x.js'), 'skip me')
    setTime(join(root, 'node_modules', 'x.js'), at)

    const evidence = scanDirectory({ dir: root, date: day, ...baseScan })
    expect(evidence.ok).toBe(true)
    expect(evidence.items.map((item) => item.rel)).toEqual(['notes.md', 'sub/shot.txt'])
    expect(evidence.items[0]?.kind).toBe('text')
    expect(evidence.items[0]?.excerpt).toContain('完成了导出改造')
    expect(evidence.items[0]?.excerpt).not.toContain('昨天')
    expect(evidence.total).toBe(2)
    expect(evidence.truncated).toBe(false)
  })

  it('include 今天新建的文件夹；excludePaths 之下一切不进素材', () => {
    const root = tempDir()
    const day = today()
    const now = new Date()
    mkdirSync(join(root, '今天新建的目录'))
    writeFileSync(join(root, '今天新建的目录', 'a.txt'), 'hello')
    setTime(join(root, '今天新建的目录', 'a.txt'), now)
    setTime(join(root, '今天新建的目录'), now)

    const excluded = join(root, 'excluded')
    mkdirSync(excluded)
    writeFileSync(join(excluded, 'b.txt'), '不会被采到')
    setTime(join(excluded, 'b.txt'), now)

    const evidence = scanDirectory({
      dir: root, date: day, ...baseScan, match: 'created',
      excludePaths: [excluded],
    })
    expect(evidence.ok).toBe(true)
    expect(evidence.items.some((item) => item.kind === 'folder')).toBe(true)
    expect(evidence.items.some((item) => item.rel.includes('excluded'))).toBe(false)
  })

  it('超过 maxFiles 时截断并标记 truncated；maxDepth 限制递归层数', () => {
    const root = tempDir()
    const at = new Date(2026, 9, 9, 10, 0)
    for (let i = 0; i < 5; i += 1) {
      writeFileSync(join(root, `f${i}.txt`), `file ${i}`)
      setTime(join(root, `f${i}.txt`), at)
    }
    mkdirSync(join(root, 'a')); mkdirSync(join(root, 'a', 'b'))
    writeFileSync(join(root, 'a', 'b', 'deep.txt'), 'too deep')
    setTime(join(root, 'a', 'b', 'deep.txt'), at)

    const evidence = scanDirectory({ dir: root, date: '2026-10-09', ...baseScan, maxDepth: 1, maxFiles: 3 })
    expect(evidence.total).toBe(5)
    expect(evidence.items).toHaveLength(3)
    expect(evidence.truncated).toBe(true)
    expect(evidence.items.every((item) => !item.rel.includes('/'))).toBe(true)
  })

  it('目录不存在 / 未配置时返回 ok:false，不抛异常', () => {
    expect(scanDirectory({ dir: '', date: '2026-10-09', ...baseScan }).ok).toBe(false)
    const missing = scanDirectory({ dir: join(tempDir(), 'nope'), date: '2026-10-09', ...baseScan })
    expect(missing.ok).toBe(false)
    expect(missing.error).toContain('不存在')
  })
})

describe('renderDirectoryEvidence', () => {
  it('包含文件摘录、图片描述与「仅作归纳依据」的提示', () => {
    const text = renderDirectoryEvidence({
      ok: true, dir: 'D:\\素材', date: '2026-10-09', match: 'created',
      total: 2, truncated: false,
      items: [
        { path: 'D:\\素材\\a.md', rel: 'a.md', name: 'a.md', kind: 'text', bytes: 10, time: '09:30', timeMs: 0, excerpt: '一行内容' },
        { path: 'D:\\素材\\s.png', rel: 's.png', name: 's.png', kind: 'image', bytes: 20, time: '10:00', timeMs: 1, description: '一张截图' },
      ],
    })
    expect(text).toContain('a.md')
    expect(text).toContain('一行内容')
    expect(text).toContain('一张截图')
    expect(text).toContain('仅作归纳依据')
  })

  it('不可用时把原因说出来', () => {
    const text = renderDirectoryEvidence({
      ok: false, dir: '', date: '2026-10-09', match: 'modified', total: 0, items: [], truncated: false, error: '未配置素材目录',
    })
    expect(text).toContain('不可用')
    expect(text).toContain('未配置素材目录')
  })
})

describe('enrichDirectoryImages', () => {
  it('用视觉大模型描述图片并写回 description（fetch 假响应）', async () => {
    const root = tempDir()
    const day = '2026-10-09'
    const at = new Date(2026, 9, 9, 11, 0)
    writeFileSync(join(root, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]))
    setTime(join(root, 'shot.png'), at)

    const evidence = scanDirectory({ dir: root, date: day, ...baseScan, maxFiles: 5 })
    expect(evidence.items[0]?.kind).toBe('image')

    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      return new Response(JSON.stringify({
        choices: [{ message: { content: '一张导出成功页面的截图，写着 3 条数据' } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch

    try {
      const llm: LlmOptions = {
        apiKey: 'sk-test', baseUrl: 'http://example.invalid/v1', model: 'm',
        timeoutMs: 10000, maxTokens: 100, temperature: 0, language: 'zh',
      }
      await enrichDirectoryImages(evidence, { readImages: true, maxImages: 6, llm })
      expect(calls).toBe(1)
      expect(evidence.items[0]?.description).toContain('导出成功页面')
      expect(renderDirectoryEvidence(evidence)).toContain('导出成功页面')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('没有配置 key 时不调网络，只记录说明', async () => {
    const evidence: DirectoryEvidence = {
      ok: true, dir: 'D:\\x', date: '2026-10-09', match: 'created' as const, total: 1, truncated: false,
      items: [{ path: 'D:\\x\\a.png', rel: 'a.png', name: 'a.png', kind: 'image' as const, bytes: 1, time: '10:00', timeMs: 0 }],
    }
    await enrichDirectoryImages(evidence, { readImages: true, maxImages: 6 })
    expect(evidence.notes?.[0]).toContain('未配置大模型 API key')
  })
})

describe('draftPrompt 带目录素材', () => {
  it('把目录证据作为独立来源段带进提示词', () => {
    const prompt = draftPrompt({
      date: '2026-10-09', previousWorkday: '2026-10-08', ownItems: [],
      gitText: '', itemSoftChars: 60, repo: 'D:\\repo',
      directoryText: '📁 目录素材：D:\\素材 在 2026-10-09 新建的素材 1 条\n📄 a.md（09:00）\n    内容',
    })
    expect(prompt).toContain('【今日素材目录')
    expect(prompt).toContain('a.md')
  })
})
