import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import {
  apply,
  coerceArg,
  inject,
  name,
  resolveDailyConfig,
  DEFAULT_REPORT_ROOT,
} from '../src/index.js'
import {
  draftDailyReport,
  draftNextItems,
  draftPrompt,
  ensureTitle,
  flattenSubject,
  gitEvidence,
  indexFilesByCommit,
  isPendingItem,
  lastSection,
  latestReportBefore,
  lintDailyContent,
  normalizeContent,
  parseDraftItems,
  parseSections,
  parseWorkDate,
  pendingItems,
  reportOutline,
  reportPaths,
  submissionText,
  topDirs,
  writeReport,
} from '../src/daily.js'
/** 需要真实 git 仓库的用例才用；通过环境变量显式提供日报根目录，默认跳过（开源仓库不带个人路径）。 */
const REAL_REPORT_ROOT = process.env.DSH_TEST_REAL_REPORT_ROOT?.trim() ?? ''

/**
 * 单元测试。
 *
 * 注意：本机 vitest 起不来（Vite 在 Windows 上 spawn `net use` 命中沙箱的
 * EPERM），所以日常回归走 `node scripts/smoke.mjs`；这里的用例留给能起子进程的
 * 环境或 CI。两者互补：smoke 校验**产物形状**，这里校验**语义**。
 *
 * 依赖真实仓库的用例（gitEvidence）只在显式提供 DSH_TEST_REAL_REPORT_ROOT 且仓库存在时运行，
 * 否则自动跳过——开源仓库不带个人路径，在别人的机器上整套也是绿的。
 */

const tempDirs: string[] = []

/** 本机默认日报根目录对应的 git 仓库是否存在（不存在就跳过真实 git 用例）。 */
function defaultRepoExists(): boolean {
  if (REAL_REPORT_ROOT.length === 0) return false
  return existsSync(join(REAL_REPORT_ROOT, '..', '..', '.git'))
}

/** 建一个临时日报根目录，测试结束自动清理。 */
function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'daily-report-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('插件形状', () => {
  it('暴露 Loader 需要的具名导出', () => {
    expect(name).toBe('yxl-dsh-daily-report')
    expect(inject).toContain('tools')
  })
})

describe('client 设置页目录选择', () => {
  it('所有目录选择按钮都传回调而不是旧的字符串字段名', () => {
    const source = readFileSync(new URL('../client/client.js', import.meta.url), 'utf8')
    expect(source).not.toContain('pickButton("reportRoot")')
    expect(source).toContain('pickButton((picked) => update({ reportRoot: picked }))')
  })
})

describe('resolveDailyConfig', () => {
  // 这个期望值必须和 src/config.ts 的兜底字面量一致——DSH 不会把 schema 的
  // .default() 折进 config，兜底在代码里。
  it('缺省时回退到代码里的兜底值', () => {
    expect(resolveDailyConfig(undefined)).toMatchObject({
      itemSoftChars: 60,
      inlinePendingItems: true,
      includeGitEvidence: true,
      includeDirectoryEvidence: false,
      directoryPath: '',
      directoryMatch: 'created',
      directoryMaxDepth: 3,
      directoryMaxFiles: 40,
      directoryReadImages: true,
      directoryMaxImages: 6,
      directoryTextChars: 800,
    })
    expect(DEFAULT_REPORT_ROOT).toBe('')
    expect(resolveDailyConfig({ reportRoot: '' }).reportRoot).toBe('')
  })

  it('解引用 .volatile() 的稳定引用（DSH 0.3 起 apply 收到的是 Volatile<T>）', () => {
    const ref = <T>(value: T): { get(): T } => ({ get: () => value })
    const options = resolveDailyConfig({
      reportRoot: ref('  D:\\volatile  ') as never,
      includeGitEvidence: ref(false) as never,
      includeDirectoryEvidence: ref(true) as never,
      directoryPath: ref('D:\\素材') as never,
      directoryMatch: ref('modified') as never,
    })
    expect(options.reportRoot).toBe('D:\\volatile')
    expect(options.includeGitEvidence).toBe(false)
    expect(options.includeDirectoryEvidence).toBe(true)
    expect(options.directoryPath).toBe('D:\\素材')
    expect(options.directoryMatch).toBe('modified')
  })

  it('把纯空白根目录视作未设置', () => {
    expect(resolveDailyConfig({ reportRoot: '   ' }).reportRoot).toBe('')
  })

  it('剥掉根目录首尾空白', () => {
    expect(resolveDailyConfig({ reportRoot: '  D:\\x  ' }).reportRoot).toBe('D:\\x')
  })

  it('非法字数上限退回 60（0 或负数会让每行都触发提示）', () => {
    expect(resolveDailyConfig({ itemSoftChars: 0 }).itemSoftChars).toBe(60)
    expect(resolveDailyConfig({ itemSoftChars: -5 }).itemSoftChars).toBe(60)
    expect(resolveDailyConfig({ itemSoftChars: 80 }).itemSoftChars).toBe(80)
  })

  it('inlinePendingItems 只在显式 false 时关闭', () => {
    expect(resolveDailyConfig({ inlinePendingItems: false }).inlinePendingItems).toBe(false)
  })
})

describe('coerceArg', () => {
  it('收敛各种参数类型', () => {
    expect(coerceArg(undefined)).toBe('')
    expect(coerceArg(null)).toBe('')
    expect(coerceArg('2026-09-30')).toBe('2026-09-30')
    expect(coerceArg(20260930)).toBe('20260930')
    expect(coerceArg(true)).toBe('true')
    // 数组/对象收敛成空串，避免把 [object Object] 写进日报。
    expect(coerceArg(['a'])).toBe('')
    expect(coerceArg({ a: 1 })).toBe('')
  })
})

describe('parseWorkDate', () => {
  it('接受真实存在的日期', () => {
    expect(parseWorkDate('2026-09-30')).toEqual({ date: '2026-09-30', month: '2026-09' })
  })

  it('拒绝格式错误', () => {
    expect(parseWorkDate('2026/09/30')).toBeUndefined()
    expect(parseWorkDate('26-09-30')).toBeUndefined()
  })

  it('拒绝不存在的日期（正则挡不住 13 月 45 日）', () => {
    expect(parseWorkDate('2026-13-01')).toBeUndefined()
    expect(parseWorkDate('2026-02-30')).toBeUndefined()
  })

  it('闰年 2 月 29 日是合法的', () => {
    expect(parseWorkDate('2028-02-29')).toEqual({ date: '2028-02-29', month: '2028-02' })
  })
})

describe('lintDailyContent', () => {
  const ok = [
    '2026-09-30（今日待办）',
    '1.【报表】-【回款率数据权限问题修正】-【50%】',
    '2.修复CRM组织架构推送薪福通问题<100%>',
  ].join('\n')

  it('放行合规日报', () => {
    const lint = lintDailyContent(ok)
    expect(lint.errors).toEqual([])
    expect(lint.itemCount).toBe(2)
    expect(lint.titleCount).toBe(1)
  })

  it('拒绝非条目行', () => {
    const lint = lintDailyContent('2026-09-30（今日待办）\n这条没有序号')
    expect(lint.errors).toHaveLength(1)
    expect(lint.errors[0]).toContain('不是合规条目')
  })

  it('拒绝超过 120 字的条目', () => {
    const lint = lintDailyContent(`1.${'长'.repeat(120)}`)
    expect(lint.errors.some((line) => line.includes('超过硬上限'))).toBe(true)
  })

  it('拒绝技术过程细节', () => {
    const cases: [string, string][] = [
      ['1.修复报错 undefined array key "x"', 'PHP 报错原文'],
      ['1.修复崩溃 stack trace 见附件', '异常堆栈'],
      ['1.改动 app/controller/Order.php', '源码文件路径'],
      ['1.改动 D:\\www\\xt-api\\app\\x', '绝对路径'],
      ['1.用 var_dump 排查', '调试语句/trace'],
      ['1.合并 feat/daily-report 分支', '分支名/提交前缀'],
    ]

    for (const [line, label] of cases) {
      const lint = lintDailyContent(line)
      expect(lint.errors.some((item) => item.includes(label))).toBe(true)
    }
  })

  it('超过 60 字只提示不拒绝', () => {
    const lint = lintDailyContent(`1.${'长'.repeat(61)}`)
    expect(lint.errors).toEqual([])
    expect(lint.softs).toHaveLength(1)
  })
})

describe('ensureTitle', () => {
  it('正文自带标题行时原样保留', () => {
    const content = '2026-09-30（今日待办）\n1.甲'
    expect(ensureTitle(content, '2026-09-30')).toEqual({ body: content, autoTitled: false })
  })

  it('缺标题行时补上目标日期那一段', () => {
    const result = ensureTitle('1.甲', '2026-09-30')
    expect(result.autoTitled).toBe(true)
    expect(result.body).toBe('2026-09-30（今日待办）\n1.甲')
  })

  it('补的是目标日期而不是已有文件的末段', () => {
    // 回归点：若补成"沿用末段标题"，追加块会挂到「昨日进度」下面。
    expect(ensureTitle('1.甲', '2026-10-09').body.startsWith('2026-10-09（今日待办）')).toBe(true)
  })
})

describe('段落解析与承继', () => {
  const report = [
    '2026-09-24（昨日进度）',
    '1.【订单】-【离职自动交接项目】-【40%，需求有变，待定】',
    '2.【报表】-【回款率数据权限问题修正】-【100%】',
    '',
    '2026-09-30（今日待办）',
    '1.【订单】-【离职自动交接项目】-【40%，需求有变，待定】',
    '2.【报表】-【回款率数据权限问题修正】-【50%】',
    '3.【报表】-【现金流预测-全阶段预测】-【0%，未开发】',
    '4.【报表】-【现金流预测排除渠道商一级客户】-【100%，已排除并重刷快照】',
  ].join('\n')

  it('按标题行切段', () => {
    const sections = parseSections(report)
    expect(sections).toHaveLength(2)
    expect(sections[0]?.title).toBe('2026-09-24（昨日进度）')
    expect(sections[1]?.items).toHaveLength(4)
  })

  it('末段就是「今日待办」那一段', () => {
    expect(lastSection(report)?.title).toBe('2026-09-30（今日待办）')
  })

  it('承继只取未完成项，已完成的 <100%> 不再带入', () => {
    const items = pendingItems(lastSection(report)!.items.join('\n'))
    expect(items).toHaveLength(3)
    expect(items.some((line) => line.includes('排除渠道商一级客户'))).toBe(false)
  })

  it('进度 100% 但带「待定」字样的仍算未完成', () => {
    expect(isPendingItem('1.甲<100% 需求有变，待定>')).toBe(true)
  })

  it('没有进度百分比的条目保守算未完成', () => {
    expect(isPendingItem('1.甲')).toBe(true)
  })

  it('重新编号后可直接当草稿', () => {
    expect(draftNextItems(['4.甲', '7.乙'])).toEqual(['1.甲', '2.乙'])
  })
})

describe('writeReport / reportOutline', () => {
  it('新建文件并落盘两段', () => {
    const root = tempRoot()
    const workDate = { date: '2026-10-09', month: '2026-10' }
    const body = '2026-10-09（今日待办）\n1.甲'

    const outcome = writeReport(root, workDate, body, false)
    expect(outcome.existed).toBe(false)
    expect(outcome.appended).toBe(false)
    expect(readFileSync(outcome.file, 'utf-8')).toBe(`${body}\n`)
  })

  it('append=true 时保留旧内容', () => {
    const root = tempRoot()
    const workDate = { date: '2026-10-09', month: '2026-10' }
    writeReport(root, workDate, '2026-10-09（今日待办）\n1.甲', false)
    const second = writeReport(root, workDate, '2026-10-09（今日待办）\n2.乙', true)

    const text = readFileSync(second.file, 'utf-8')
    expect(text).toContain('1.甲')
    expect(text).toContain('2.乙')
    expect(second.appended).toBe(true)
  })

  it('outline 把上一份的未完成项做成草稿', () => {
    const root = tempRoot()
    const previous = { date: '2026-10-08', month: '2026-10' }
    writeReport(
      root,
      previous,
      ['2026-10-08（今日待办）', '1.【甲】-【未完成】-【40%】', '2.【乙】-【已完成】-【100%】'].join('\n'),
      false,
    )

    const outline = reportOutline(root, { date: '2026-10-09', month: '2026-10' }, { now: new Date(2026, 9, 9) })
    expect(outline.exists).toBe(false)
    expect(outline.previousFile).toContain('2026-10-08-日报.txt')
    expect(outline.previousTitle).toBe('2026-10-08（今日待办）')
    expect(outline.candidates).toHaveLength(1)
    expect(outline.draftItems).toEqual(['1.【甲】-【未完成】-【40%】'])
    expect(outline.weekday).toBe('周五')
  })

  it('目标日期已有文件时 outline 带出原文', () => {
    const root = tempRoot()
    const workDate = { date: '2026-10-09', month: '2026-10' }
    writeReport(root, workDate, '2026-10-09（今日待办）\n1.甲', false)

    const outline = reportOutline(root, workDate)
    expect(outline.exists).toBe(true)
    expect(outline.existing).toContain('1.甲')
  })

  it('承继只取末段，不把「昨日进度」段一起带进来', () => {
    // 回归点：整份文件扫一遍会让候选成对重复（每条出现两次）。
    const outlineRoot = tempRoot()
    const previousDate = { date: '2026-10-08', month: '2026-10' }
    writeReport(outlineRoot, previousDate, [
      '2026-10-07（昨日进度）',
      '1.【甲】-【旧快照】-【40%】',
      '',
      '2026-10-08（今日待办）',
      '1.【甲】-【未完成】-【40%】',
      '2.【乙】-【已完成】-【100%】',
    ].join('\n'), false)

    const outline = reportOutline(outlineRoot, { date: '2026-10-09', month: '2026-10' })
    expect(outline.candidates).toEqual(['1.【甲】-【未完成】-【40%】'])
  })

  it('按文件名挑「上一份」，忽略 bak 目录与 mtime 干扰', () => {
    const root = tempRoot()
    for (const date of ['2026-10-01', '2026-10-08', '2026-10-09']) {
      writeReport(root, { date, month: '2026-10' }, `${date}（今日待办）\n1.甲`, false)
    }

    // bak 里放一份"文件名日期更大"的 md：它若被算进来，承继就会取错文件。
    mkdirSync(join(root, 'bak'), { recursive: true })
    writeFileSync(join(root, 'bak', '2026-12-31.md'), '2026-12-31（今日待办）\n1.不该被读到', 'utf-8')

    expect(latestReportBefore(root, '2026-10-09')).toContain('2026-10-08-日报.txt')
    expect(latestReportBefore(root)).toContain('2026-10-09-日报.txt')
  })
})

describe('submissionText', () => {
  it('两段各条一个 <p>，尖括号已转义', () => {
    const text = submissionText([
      '2026-09-24（昨日进度）',
      '1.甲<40%>',
      '',
      '2026-09-30（今日待办）',
      '1.甲<50% 待定>',
    ].join('\n'))

    expect(text).toContain('keyItems（昨日进度）')
    expect(text).toContain('<p>1.甲&lt;40%&gt;</p>')
    expect(text).toContain('todayFocus（今日待办）')
    expect(text).toContain('<p>1.甲&lt;50% 待定&gt;</p>')
    expect(text).toContain('risksAndHelp：（空）')
  })
})

describe('git 证据（依赖真实仓库；不存在时自动跳过）', () => {
  it(
    'gitEvidence 在真实仓库上能取到当天提交并过滤作者',
    { skip: !defaultRepoExists() },
    () => {
      const evidence = gitEvidence(REAL_REPORT_ROOT, '2026-10-08')
      expect(evidence.ok).toBe(true)
      expect(evidence.repo).toBe('D:\\www\\xt-api')
      expect(evidence.total).toBeGreaterThan(0)
      const repoEmail = execFileSync('git', ['config', 'user.email'], {
        cwd: 'D:\\www\\xt-api',
        encoding: 'utf8',
      }).trim()
      expect(evidence.author).toBe(repoEmail)
      expect(evidence.filteredByAuthor).toBe(true)
      // 渲染出来的文本不含任何完整文件路径（日报禁止技术细节）。
      expect(evidence.text).not.toContain('.php')
      expect(evidence.text).toContain('git 证据')
      // merge 提交没有文件行 → 0 个文件，是预期而不是解析失败。
      expect(evidence.commits.some((commit) => commit.files === 0)).toBe(true)
    },
  )

  it(
    '作者过滤取不到时退一步给全仓库提交，并标明含他人',
    { skip: !defaultRepoExists() },
    () => {
      const fallback = gitEvidence(REAL_REPORT_ROOT, '2026-10-08', { author: 'nobody@example.invalid' })
      expect(fallback.ok).toBe(true)
      expect(fallback.filteredByAuthor).toBe(false)
      expect(fallback.total).toBeGreaterThan(0)
      expect(fallback.text).toContain('含他人提交')
    },
  )

  it('非 git 仓库收敛成 ok=false，不抛异常', () => {
    const evidence = gitEvidence(tempRoot(), '2026-10-08')
    expect(evidence.ok).toBe(false)
    expect(evidence.reason).toContain('不是 git 仓库')
  })
})

describe('git 证据解析（不需要 git）', () => {
  it('按 hash 索引文件清单', () => {
    const index = indexFilesByCommit([
      '@@aaa',
      'app/core/A.php',
      'app/core/B.php',
      '',
      '@@bbb',
      'app/admin/C.php',
      '',
      '@@ccc',
    ].join('\n'))

    expect([...index.keys()]).toEqual(['aaa', 'bbb', 'ccc'])
    expect(index.get('aaa')).toHaveLength(2)
    expect(index.get('bbb')).toEqual(['app/admin/C.php'])
    // merge 提交没有任何文件行 → 空数组（不是"解析失败"）。
    expect(index.get('ccc')).toEqual([])
  })

  it('目录归纳只保留两段并按出现次数排序', () => {
    expect(topDirs([
      'app/core/report/a.php',
      'app/core/report/b.php',
      'app/admin/logic/c.php',
      'app/core/org/d.php',
      'README.md',
    ])).toEqual(['app/core', 'app/admin'])
  })

  it('折行标题被压成一行', () => {
    const flat = flattenSubject("Merge pull request 'fix(x): 很长的标题'\nfrom hotfix/x into master")
    expect(flat).not.toContain('\n')
    expect(flat).toContain('from hotfix/x into master')
  })

  it('过长标题截断并加省略号', () => {
    expect(flattenSubject('长'.repeat(200))).toHaveLength(121)
  })
})

describe('AI 草稿解析（不需要网络）', () => {
  it('丢掉代码围栏、标题行与列表符号，只留条目', () => {
    const items = parseDraftItems([
      '```',
      '2026-10-08（今日待办）',
      '1.【报表】-【甲】-【100%，已提交】',
      '- 2.【项目】-【乙】-【70%，待验证】',
      '* 3.【订单】-【丙】-【40%，待定】',
      '以上是今天的条目。',
      '```',
    ].join('\n'))

    expect(items).toEqual([
      '1.【报表】-【甲】-【100%，已提交】',
      '2.【项目】-【乙】-【70%，待验证】',
      '3.【订单】-【丙】-【40%，待定】',
    ])
  })

  it('模型一句话都不给条目时返回空数组（由调用方报错）', () => {
    expect(parseDraftItems('抱歉，我无法完成这个请求。')).toEqual([])
  })

  it('提示词里带承继项、git 证据与禁令', () => {
    const prompt = draftPrompt({
      date: '2026-10-08',
      previousWorkday: '2026-10-07',
      ownItems: ['1.【报表】-【未完成】-【50%】'],
      gitText: '- 16:42 fix(现金流预测): 明细导出文件名按格子命名（1 个文件）',
      itemSoftChars: 60,
      repo: 'D:\\www\\xt-api',
    })

    expect(prompt).toContain('1.【报表】-【未完成】-【50%】')
    expect(prompt).toContain('明细导出文件名按格子命名')
    expect(prompt).toContain('严禁')
    expect(prompt).toContain('不要输出标题行')
    // 证据里的技术语言必须同时被标注为"仅作归纳依据"。
    expect(prompt).toContain('仅作归纳依据')
  })

  it('没有 key 时明确报错，不去瞎调网络', async () => {
    await expect(draftDailyReport(
      { llm: { apiKey: '', baseUrl: 'http://127.0.0.1:1', model: 'x', timeoutMs: 1000, maxTokens: 10, temperature: 0, language: 'zh' }, itemSoftChars: 60 },
      { date: '2026-10-08', previousWorkday: '2026-10-07', ownItems: [], gitText: '', repo: 'x' },
    )).rejects.toThrow(/未配置大模型 API key/)
  })

  it('网络不通时抛带地址的可读错误（而不是静默失败）', async () => {
    await expect(draftDailyReport(
      // 127.0.0.1:1 上不会有服务，fetch 必然失败。
      { llm: { apiKey: 'sk-test', baseUrl: 'http://127.0.0.1:1', model: 'x', timeoutMs: 2000, maxTokens: 10, temperature: 0, language: 'zh' }, itemSoftChars: 60 },
      { date: '2026-10-08', previousWorkday: '2026-10-07', ownItems: [], gitText: '', repo: 'x' },
    )).rejects.toThrow(/调用大模型失败/)
  })
})

describe('reportPaths', () => {
  it('按 {yyyy-mm} 建目录、文件名带「日报」后缀', () => {
    const paths = reportPaths('D:\\reports', { date: '2026-10-09', month: '2026-10' })
    expect(paths.file).toBe('D:\\reports\\2026-10\\2026-10-09-日报.txt')
  })
})

describe('normalizeContent', () => {
  it('统一换行并压掉连续空行', () => {
    expect(normalizeContent('1.甲\r\n\r\n\r\n2.乙\r\n')).toBe('1.甲\n\n2.乙')
  })
})

interface RegisteredTool {
  readonly name: string
  execute(args: Record<string, unknown>): Promise<unknown>
  output: { render(args: unknown, value: string): { type: string; text: string }[] }
}

/** 最小假上下文：只实现本插件真正用到的成员。 */
function fakeContext(): { ctx: Context; registered: RegisteredTool[] } {
  const registered: RegisteredTool[] = []
  const fake = {
    tools: { register: (tool: RegisteredTool) => { registered.push(tool) } },
    systemPrompt: { section: () => () => {} },
    on: () => () => {},
    get: () => undefined,
    effect: () => () => {},
  }
  return { ctx: fake as unknown as Context, registered }
}

describe('apply / execute', () => {
  it('未配置日报目录时调用工具：给出明确提示并终止（取证/写盘都不执行）', async () => {
    const { ctx, registered } = fakeContext()
    apply(ctx, { reportRoot: '', includeGitEvidence: false })

    await expect(registered[0]!.execute({})).rejects.toThrow(/未配置日报目录/)
    await expect(registered[0]!.execute({
      content: '2026-10-09（今日待办）\n1.甲<100%>',
      work_date: '2026-10-09',
    })).rejects.toThrow(/未配置日报目录/)
  })

  it('注册 daily_report 工具', () => {
    const { ctx, registered } = fakeContext()
    apply(ctx, { reportRoot: tempRoot() })

    expect(registered).toHaveLength(1)
    expect(registered[0]?.name).toBe('daily_report')
  })

  it('execute 写盘并回报路径与条目数', async () => {
    const root = tempRoot()
    const { ctx, registered } = fakeContext()
    apply(ctx, { reportRoot: root })

    const result = await registered[0]!.execute({
      content: '2026-10-09（今日待办）\n1.甲<100%>',
      work_date: '2026-10-09',
    }) as string

    expect(result).toContain('✅ 日报已写入')
    expect(result).toContain('合规条目：1 条')
  })

  it('execute 对违规条目抛错（而不是把错误当返回值）', async () => {
    const { ctx, registered } = fakeContext()
    apply(ctx, { reportRoot: tempRoot() })

    await expect(registered[0]!.execute({ content: '1.改动 app/x.php' }))
      .rejects.toThrow(/不符合「简短直观」强约束/)
  })

  it('execute 对非法日期抛错', async () => {
    const { ctx, registered } = fakeContext()
    apply(ctx, { reportRoot: tempRoot() })

    await expect(registered[0]!.execute({ content: '1.甲', work_date: '2026-13-01' }))
      .rejects.toThrow(/work_date 格式/)
  })

  it('execute 不传 content 时只取证、不写盘', async () => {
    const root = tempRoot()
    const { ctx, registered } = fakeContext()
    apply(ctx, { reportRoot: root, includeGitEvidence: false })

    const result = await registered[0]!.execute({ work_date: '2026-10-09' }) as string
    expect(result).toContain('日报取证')
    expect(result).toContain('未写盘')
    // 关键：目录里不该多出任何文件。
    expect(existsSync(join(root, '2026-10'))).toBe(false)
  })

  it('content 传数组时被 DSH 0.3 的参数校验拒绝，也不会写盘', async () => {
    const root = tempRoot()
    const { ctx, registered } = fakeContext()
    apply(ctx, { reportRoot: root, includeGitEvidence: false })

    // DSH 0.3 的 defineTool 在 execute 之前就会按 JSON Schema 校验参数：
    // 数组 content 直接是 ToolArgsError，连 execute 都进不来（0.2.x 时能进来）。
    await expect(registered[0]!.execute({ content: ['1.甲'] }))
      .rejects.toThrow(/must be a string/)
    expect(existsSync(join(root, '2026-10'))).toBe(false)
  })

  it('execute 拒绝违规条目（抛错而不是把错误当返回值）', async () => {
    const { ctx, registered } = fakeContext()
    apply(ctx, { reportRoot: tempRoot() })

    await expect(registered[0]!.execute({ content: '1.改动 app/x.php' }))
      .rejects.toThrow(/不符合「简短直观」强约束/)
  })
})
