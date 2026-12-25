import { describe, expect, it } from 'vitest'
import { DEFAULT_REPORT_TEMPLATE, resolveDailyConfig, stringList } from '../src/config.js'
import { renderEvidence } from '../src/index.js'
import {
  collectGitEvidences,
  draftDailyReport,
  draftPrompt,
  gitReposOf,
  lintDailyContent,
  renderTemplateSample,
  validateReportTemplate,
} from '../src/daily.js'
import { directoryDirList } from '../src/directory.js'

describe('多选配置解析', () => {
  it('stringList 去空、trim、去重，非数组返回空数组', () => {
    expect(stringList(['  a  ', 'b', 'a', '  ', 3, null])).toEqual(['a', 'b'])
    expect(stringList('not-an-array')).toEqual([])
    expect(stringList(undefined)).toEqual([])
  })

  it('resolveDailyConfig 读取 gitRepos / gitAuthor / directoryPaths / session 配置', () => {
    const options = resolveDailyConfig({
      reportRoot: 'D:\\reports',
      gitRepos: ['  D:\\one  ', 'D:\\two', 'D:\\one'] as never,
      gitAuthor: '  me@example.com  ' as never,
      directoryPaths: ['D:\\materials-a', 'D:\\materials-b'] as never,
      includeSessionEvidence: true as never,
      sessionIds: ['s1', ' s2 ', 's1'] as never,
      sessionMaxChars: 1234 as never,
      sessionWorkspaceIds: [' w1 ', 'w2', 'w1'] as never,
      sessionMaxSessions: 5 as never,
      reportTemplate: '{{date}}（今日待办）\n{{items}}' as never,
    })
    expect(options.gitRepos).toEqual(['D:\\one', 'D:\\two'])
    expect(options.gitAuthor).toBe('me@example.com')
    expect(options.directoryPaths).toEqual(['D:\\materials-a', 'D:\\materials-b'])
    expect(options.includeSessionEvidence).toBe(true)
    expect(options.sessionIds).toEqual(['s1', 's2'])
    expect(options.sessionMaxChars).toBe(1234)
    expect(options.sessionWorkspaceIds).toEqual(['w1', 'w2'])
    expect(options.sessionMaxSessions).toBe(5)
    expect(options.reportTemplate).toBe('{{date}}（今日待办）\n{{items}}')
  })

  it('旧单值配置仍可迁移：只给了 gitRepo / directoryPath 时转成单元素数组', () => {
    const options = resolveDailyConfig({
      reportRoot: 'D:\\reports',
      gitRepos: [] as never,
      gitRepo: 'D:\\legacy-repo' as never,
      directoryPaths: [] as never,
      directoryPath: 'D:\\legacy-dir' as never,
    })
    expect(options.gitRepos).toEqual(['D:\\legacy-repo'])
    expect(options.directoryPaths).toEqual(['D:\\legacy-dir'])
  })

  it('默认模板有值：未配置或配置为空串时使用标准两段式默认模板', () => {
    const defaults = resolveDailyConfig({ reportRoot: 'D:\\reports' })
    expect(defaults.reportTemplate).toBe(DEFAULT_REPORT_TEMPLATE)
    expect(defaults.reportTemplate).toContain('{{previousDate}}（昨日进度）')
    expect(defaults.reportTemplate).toContain('{{date}}（今日待办）')

    const blankInConfig = resolveDailyConfig({ reportRoot: 'D:\\reports', reportTemplate: '   ' as never })
    expect(blankInConfig.reportTemplate).toBe(DEFAULT_REPORT_TEMPLATE)
  })
})

describe('日报格式模板', () => {
  const sample = DEFAULT_REPORT_TEMPLATE

  it('空模板不合法；默认模板合法；必须包含 {{items}} 且第一行是日期标题', () => {
    expect(validateReportTemplate('')).toContain('{{items}}')
    expect(validateReportTemplate(sample)).toBeUndefined()
    expect(validateReportTemplate('{{date}}（今日待办）')).toContain('{{items}}')
    expect(validateReportTemplate('{{date}}（今日待办）\n{{unknown}} {{items}}')).toContain('未知占位符')
    expect(validateReportTemplate('{{date}}（今日待办）\n前缀 {{items}}')).toContain('单独占一行')
    expect(validateReportTemplate('日报 {{date}}\n{{items}}')).toContain('日期标题')
  })

  it('lint 放行模板里的普通文字行（如自定义小标题），仍会校验条目并拦截非模板杂行', () => {
    const template = '{{date}}（今日待办）\n=== 今日完成 ===\n{{items}}'
    expect(validateReportTemplate(template)).toBeUndefined()
    const content = '2026-12-25（今日待办）\n=== 今日完成 ===\n1.【模块】-【事项】-【100%】'
    expect(lintDailyContent(content).errors.length).toBeGreaterThan(0)
    expect(lintDailyContent(content, template).errors).toEqual([])
    const bad = `${content}\n不是模板里的杂行`
    expect(lintDailyContent(bad, template).errors.length).toBeGreaterThan(0)
  })

  it('renderTemplateSample 用示例值替换所有占位符', () => {
    const rendered = renderTemplateSample(sample)
    expect(rendered).toContain('2026-08-18')
    expect(rendered).not.toContain('{{')
  })

  it('draftPrompt 把逐源顺序调整为：会话 → git → 目录，并带模板', () => {
    const prompt = draftPrompt({
      date: '2026-12-25',
      previousWorkday: '2026-12-24',
      ownItems: [],
      gitText: 'GIT_EVIDENCE',
      itemSoftChars: 60,
      repo: 'D:\\repo',
      directoryText: 'DIR_EVIDENCE',
      sessionText: 'SESSION_EVIDENCE',
      template: sample,
    })
    expect(prompt.indexOf('SESSION_EVIDENCE')).toBeLessThan(prompt.indexOf('GIT_EVIDENCE'))
    expect(prompt.indexOf('GIT_EVIDENCE')).toBeLessThan(prompt.indexOf('DIR_EVIDENCE'))
    expect(prompt).toContain('日报格式模板')
  })

  it('draftDailyReport 有模板时保留模板的两段结构并走模板 lint', async () => {
    const originalFetch = globalThis.fetch
    let requestBody: { messages?: { content?: string }[] } | undefined
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body)) as typeof requestBody
      const content = [
        '```text',
        '2026-12-24（昨日进度）',
        '1.【模块A】-【待办】-【70%】',
        '',
        '2026-12-25（今日待办）',
        '1.【模块A】-【待办】-【70%】',
        '2.【模块B】-【新增】-【100%】',
        '```',
      ].join('\n')
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })
    }) as typeof fetch
    try {
      const result = await draftDailyReport(
        {
          llm: {
            apiKey: 'test-key', baseUrl: 'http://example.invalid/v1', model: 'x',
            timeoutMs: 1000, maxTokens: 100, temperature: 0, language: 'zh',
          },
          itemSoftChars: 60,
        },
        {
          date: '2026-12-25', previousWorkday: '2026-12-24', ownItems: [],
          gitText: '', repo: 'x', template: DEFAULT_REPORT_TEMPLATE,
        },
      )
      expect(result.content).toContain('2026-12-24（昨日进度）')
      expect(result.content).toContain('2026-12-25（今日待办）')
      expect(result.content).not.toContain('```')
      expect(result.lint.errors).toEqual([])
      expect(result.items).toHaveLength(3)
      expect(requestBody?.messages?.[1]?.content).toContain('【日报格式模板】')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

describe('取证回执的证据顺序', () => {
  it('DSH 会话块排在参考来源（git / 目录）之前', () => {
    const options = resolveDailyConfig({
      reportRoot: 'D:\\no-such-daily-report-root-xyz',
      includeGitEvidence: false as never,
      includeDirectoryEvidence: false as never,
      includeSessionEvidence: false as never,
    })
    const text = renderEvidence(options, { date: '2026-12-25', month: '2026-12' }, '', 'DIR_BLOCK', 'SESSION_BLOCK')
    expect(text.indexOf('SESSION_BLOCK')).toBeGreaterThan(0)
    expect(text.indexOf('SESSION_BLOCK')).toBeLessThan(text.indexOf('DIR_BLOCK'))
  })
})

describe('多仓库 / 多目录工具函数', () => {
  it('gitReposOf：新数组优先，旧单值兜底，再按 reportRoot 反推', () => {
    expect(gitReposOf({ reportRoot: 'D:\\x', gitRepos: [' A ', 'A', 'B'] })).toEqual(['A', 'B'])
    expect(gitReposOf({ reportRoot: 'D:\\x', gitRepos: [], gitRepo: 'D:\\legacy' })).toEqual(['D:\\legacy'])
    expect(gitReposOf({ reportRoot: 'D:\\x\\y' }).length).toBe(1)
  })

  it('directoryDirList：新数组优先，旧单值兜底', () => {
    expect(directoryDirList({ directoryPaths: ['A', 'B', 'A'], directoryPath: '' })).toEqual(['A', 'B'])
    expect(directoryDirList({ directoryPaths: [], directoryPath: 'C' })).toEqual(['C'])
    expect(directoryDirList({ directoryPaths: [], directoryPath: '' })).toEqual([])
  })

  it('collectGitEvidences 对不存在的仓库收敛成 ok:false，不影响其它仓库', () => {
    const evidences = collectGitEvidences('D:\\x', '2026-12-25', {
      repos: ['D:\\definitely-missing-repo-xyz'],
    })
    expect(evidences).toHaveLength(1)
    expect(evidences[0]?.ok).toBe(false)
    expect(evidences[0]?.repo).toBe('D:\\definitely-missing-repo-xyz')
  })
})
