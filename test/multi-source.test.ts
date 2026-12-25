import { describe, expect, it } from 'vitest'
import { resolveDailyConfig, stringList } from '../src/config.js'
import { collectGitEvidences, gitReposOf } from '../src/daily.js'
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
    })
    expect(options.gitRepos).toEqual(['D:\\one', 'D:\\two'])
    expect(options.gitAuthor).toBe('me@example.com')
    expect(options.directoryPaths).toEqual(['D:\\materials-a', 'D:\\materials-b'])
    expect(options.includeSessionEvidence).toBe(true)
    expect(options.sessionIds).toEqual(['s1', 's2'])
    expect(options.sessionMaxChars).toBe(1234)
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
