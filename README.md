# yxl-dsh-daily-report

把「每日日报」做成 DSH 插件：**格式强校验 + 未完成事项承继 + git 提交证据 + 目录素材 + DSH 会话证据**，
并提供一条可选的**定时确认弹窗**。

## 按 DSH 版本选择标签（重要）

| 你的 DSH 版本 | 插件版本 / 标签 | 安装命令 |
|---|---|---|
| `0.3.0-rc.5`（0.3.x 线） | `0.3.0` / `v0.3.0` | `dsh plugin --profile <profile> add "github:yxl57004988/yxl-dsh-daily-report#v0.3.0"` |

> 请带上 `#v0.3.0` 标签，或固定到完整 commit（见「安装（GitHub，非 npm）」）。
> 本插件目前只有 DSH 0.3 线，未适配 0.2.x；`0.4.0-alpha.1` 也不在支持范围内。

## 版本与兼容性

- 插件版本：`0.3.0`（Git tag：`v0.3.0`）
- 支持的 DSH：`^0.3.0-rc.5`（即 `>=0.3.0-rc.5 <0.4.0-0`）
- 已验证：`0.3.0-rc.5`
- 依赖：Cordis `4.2.1`、schemastery `3.20.x`、dsh-tools `0.3.0-rc.5`

说明：

- 官方 DSH 0.3.x 还有 `0.3.0-alpha.1`、`0.3.0-rc.1`–`rc.4`，但它们不在本插件
  `engines.dsh` 支持范围内，也未逐版本验证；`0.4.0-alpha.1` 属于下一条线。

## 安装（GitHub，非 npm）

本插件不发布到 npm，直接用 GitHub 安装。

方式一：DSH 插件管理器里填 Git 仓库地址 `https://github.com/yxl57004988/yxl-dsh-daily-report`。
方式二：命令行安装并锁定标签：

```powershell
dsh plugin --profile <profile> add "github:yxl57004988/yxl-dsh-daily-report#v0.3.0"
```

也可以固定到完整 commit（便于复现）：

```powershell
dsh plugin --profile <profile> add "github:yxl57004988/yxl-dsh-daily-report#<40位commit>"
```

安装后确认：

```powershell
dsh --profile <profile> --dump-config | Select-String "yxl-dsh-daily-report"
```

- `lib/` 已随仓库入库，GitHub 安装直接使用产物，安装期不需要运行构建脚本
  （`package.json` 没有 `prepare` / `postinstall`）
- 插件未发布 npm；GitHub 安装的版本更新不会像 npm 包那样自动发现，升级时请用上面的命令
  按标签重装或固定到新 commit
- 安装后先到 **设置 → 日报 → 日报目录** 填一个目录（没有默认值）

## 它解决什么

日报有两条入口，共用同一份校验与落盘逻辑：

| 入口 | 谁触发 | 干什么 |
|---|---|---|
| `daily_report` 工具 | 在 DSH 里说「写日报」 | 取证（承继 + git / 目录 / 会话证据）→ 模型归纳 → 预览确认 → 落盘 |
| 定时确认弹窗 | 计划任务（工作日定时） | 弹窗预填承继项 → 人工编辑确认 → 落盘 |

## 日报口径（插件自带提示词）

装上插件后，模型会自动获得一段系统提示（`ctx.systemPrompt.section`，段名 `plugin:daily-report-guidance`）：

- **格式**：`序号.事项描述<进度% 备注>`，两段固定为 `{上一工作日}（昨日进度）` + `{当日}（今日待办）`；
- **承继**：上一工作日未完成（<100% 或标注待定/待开发/需求有变）的条目必须原样带入；
- **禁技术细节**：报错原文、堆栈、文件路径、分支名、`feat/fix` 前缀都不进正文；
- **git 证据只是依据**：`fix(export): 导出文件名按模板命名`
  要转成 `【模块A】-【导出文件名按模板命名】-【100%】`。

这段提示随插件走，不需要额外的提示词配置文件。不想要它可以设 `includePromptGuidance: false`。

## 设置页（DSH 0.3：设置 → 日报）

![设置 → 日报](docs/settings-page.png)

浏览器半边 `client/client.js`（构建成 `lib/client.js`）在 `settings.section` 注册一页「日报」：
读 `ctx.configForms` 的表单快照，用 `form.mutate()` 写回 profile 的 `cordis.patch.yml`，
保存后**立即生效，无需重启**。

能配的项（设置页顺序）：

- **日报目录**（`reportRoot`）：输入框 +「选择目录」按钮（走 `ctx.uiWorkspace.pickDirectory()` 的 Host 原生目录选择器）。
  **必填，没有默认值**；未配置时调用 `daily_report` 会直接提示并终止，不会读写任何日报文件
- **DSH 会话**（第一参考来源）：
  - 勾选多个工作区即可，不再逐会话勾选；自动取这些工作区在目标日期有消息的会话
  - 默认用 `daily_report` 的 `work_date`（当天）；补历史日报传过去日期即可
  - 每个会话最多摘录字数、最多纳入会话数
- **参考来源**（可同时勾）：
  - **Git 提交**：Git 仓库（可多选，逐条「选择目录 / 移除」）、提交作者（`git --author`，留空读各仓库 `user.email`）、最多提交条数
  - **目录素材**：素材目录（可多选）、当日判定（按创建时间 / 按修改时间）、递归层数、最多素材条数、
    「读取图片内容」开关、最多识别图片数、每个文本摘录字数
- **日报格式模板**（`reportTemplate`）：textarea 已默认填入标准两段式模板，可自行修改；
  提供「恢复默认模板」+「预览」（用示例值渲染）
- 保存 / 放弃修改 / 未保存提示

这些可编辑字段在 Config 里都是 `.volatile()`：`apply` 不把它们缓存成常量，每次 `daily_report`
执行 `resolveDailyConfig(config)` 时才 `.get()`。配置变更还会触发 `loader/volatile-update`，
插件把生效值镜像回 `daily-report.config.json`，所以独立运行的 CLI / 定时任务也能看到新设置。

### 目录素材（参考来源）怎么工作

`includeDirectoryEvidence: true` 且填了 `directoryPath` 之后，`daily_report` 的取证回执与
`cli.js outline/draft` 都会多一段「📁 目录素材」：

- 递归扫描该目录，按 `directoryMatch` 判断是否命中目标日期（`created` = birthtime 创建时间，
  `modified` = mtime 修改时间；本地时区 00:00–24:00）；
- 跳过 `node_modules` / `.git` / `dist` / `build` 等目录；自动排除日报根目录本身；
- 文本按扩展名识别，最多摘录 `directoryTextChars` 个字符（默认 800，>4MB 的文件不读内容）；
- 图片在 `directoryReadImages` 打开时调用配置的 `llm` 视觉能力生成一句描述
  （同一张图按「路径 + 大小 + mtime」缓存到 `~/.dsh/cache/daily-report/directory-images.json`），
  一次最多识别 `directoryMaxImages` 张；
- 当天新建的文件夹也会列一行；`directoryMaxFiles` 只取最早的 N 条，超出标 `truncated`。

这些只是**证据**（给模型归纳用，仍会提示「不要照抄路径/文件名/技术细节」）；写入日报正文
仍走原来的格式强校验。目录读不到、没配置或识别失败都只会在回执里降级说明，不会让工具报错。

### DSH 会话（第一参考来源）怎么工作

![设置 → 日报 的 DSH 会话与参考来源](docs/settings-sessions.png)

勾选 `includeSessionEvidence` 并勾选若干工作区（`sessionWorkspaceIds`）后：

- host 用 `ctx.workspaceRegistry.list()` 取所选工作区的 `sessionIds`，再用
  `ctx.sessionPersistence.open(id, 'read')` 读日志；
- 只取 `user/message` / `assistant/message` 中**事件时间属于目标日期**的消息；
  `<system-reminder>`、审批策略变更、后台任务通知等环境注入的伪用户消息、子代理会话会被过滤；
- 每个会话按 `sessionMaxChars`（默认 3000）限流：先放用户消息，再从最新助手消息往前补；
  超出标「摘录已截断」；
- 一次最多纳入 `sessionMaxSessions`（默认 8）个有消息的会话；
- 默认按 `daily_report` 的 `work_date`（当天）筛。新开会话说「补 12-23 的日报」→
  模型调 `daily_report(work_date: '2026-12-23')`，会自动从已勾选工作区里找那天的会话，
  不用回设置页重新勾；
- 注意：会话素材目前只在 **DSH host 的 `daily_report` 工具**里生效（需要 host 的
  `workspaceRegistry`、`sessionPersistence` 服务）；独立 `lib/cli.js` 不读会话。

### 日报格式模板怎么用

`reportTemplate` 是一段带占位符的文本，默认值为标准两段式模板（设置页里已填入，
可自行修改），保存后即时生效：

```text
{{previousDate}}（昨日进度）
{{previousItems}}

{{date}}（今日待办）
{{items}}
```

可用占位符：

| 占位符 | 含义 |
|---|---|
| `{{date}}` | 当日日期，如 `2026-12-25` |
| `{{weekday}}` | 中文星期，如 `周五` |
| `{{previousDate}}` | 上一份日报的真实来源日期 |
| `{{previousItems}}` | 上一份未完成条目 |
| `{{newItems}}` | 当天新增条目 |
| `{{items}}` | 今日待办的全部条目（含承继 + 新增） |

- 模板不能为空，必须包含 `{{items}}`；`{{items}}` / `{{previousItems}}` / `{{newItems}}` 必须各自单独占一行；
- 第一行必须仍然是由 `{{date}}` 或 `{{previousDate}}` 开头的日期标题（如 `{{date}}（今日待办）`）；
- 模板只管排版外壳（自定义小标题、说明文字、顺序），条目行仍必须符合
  `序号.【模块】-【事项】-【进度%，备注】`，照常走禁用词、字数与 `%` 的强校验；
- 设置页提供「恢复默认模板」和示例值预览；非法模板在保存前提示、写入时拒绝。

## 两种调用方式（工具）

```
daily_report()                             → 只取证，不写盘（回执带回承继清单 + git 证据）
daily_report(content, work_date?, append?) → 校验后写入
```

**为什么要有"只取证"这一档**：如果只能靠"先传占位内容"取证，占位内容会被真的写进日报。
无 `content` 时工具**不碰任何文件**，只把证据与下一步说明回给模型。

校验失败（含禁用词、超 120 字）一律 **抛错**，而不是把 `❌ …` 当正常返回值——
后者会让模型分不清"写成了"和"被拒了"。

## 日报规则与模拟样例

下面说明日报的排版约定与常见坑。**除占位符外，本节日期、数字、模块名与条目全部是虚构的模拟示例，不对应任何真实项目或历史记录。**

### 1. 固定两段，修订默认整份覆盖

标准日报固定两段：`{来源日}（昨日进度）` + `{当日}（今日待办）`。
`append` 默认是 **false（整份覆盖）**：同一天再写一次通常是修订；若使用追加，容易把两段内容重复一遍。
例如模拟情形：正文已经含两段，追加同一份内容会变成 4 段，所以默认覆盖。

### 2. 未完成事项按顺序承继

| 规则 | 说明 |
|---|---|
| 「昨日进度」列出上一份「今日待办」中仍未完成的事项 | 原样承继、保持顺序 |
| 「今日待办」先带入这些承继项，再追加当天新增 | 同序、同措辞 |
| 已 100% 完成的条目不再出现在「昨日进度」 | 当天完成/进展写在「今日待办」对应条目里 |

模拟示例（条目均为虚构）：

```text
2026-01-04（昨日进度）
1.【模块A】-【未完成事项示例】-【60%，方案已定稿，待开发】

2026-01-05（今日待办）
1.【模块A】-【未完成事项示例】-【70%，待验证】
2.【模块B】-【新增事项示例】-【100%，已提交】
```

### 3. 第一段标题用**内容所属那天**，不是"上一个工作日"

模拟场景：上一份日报文件标题是 `2026-01-02（今日待办）`，中间间隔了几天没有写日报；
到了 `2026-01-06` 写下一份时，第一段标题应为 `2026-01-02（昨日进度）`（真实来源日），
而不是按"上一个工作日"推算出来的 `2026-01-05（昨日进度）`。
工具现在会从上一份日报的标题里读取**真实日期**，并直接告诉模型「第一段标题应为 `YYYY-MM-DD（昨日进度）`」。

### 4. 统一使用规范格式

统一写法是 `序号.【模块】-【事项】-【进度%，备注】`，不要使用已废弃的 `<进度%>` 包裹写法。
模拟对照：

```text
1.【模块A】-【导出文件名按模板命名】-【100%，已提交】
2.【模块B】-【列表筛选条件修正】-【60%，待验证】
```

### 5. git 证据按 `user.email` 过滤是对的

同一个人可能有多个显示名，但邮箱相对稳定；设置里的「提交作者」可显式指定
`git --author` 过滤串，留空时读取各仓库自己的 `user.email`。
不过滤会把同事的提交也记成自己的，所以个人日报默认按作者过滤。

## 一键生成（AI 草稿）

```powershell
# 取证 → 调大模型把当天 git 提交归纳成条目 → 输出草稿（不写盘）
node lib\cli.js draft --date 2026-01-05

# 校验通过后直接落盘
node lib\cli.js draft --save
```

模拟输出示例（以下条目均为虚构）：

```
2026-01-05（今日待办）
1.【模块A】-【示例事项一】-【40%，需求有变，待定】
2.【模块B】-【示例事项二】-【50%，待确认】
3.【模块A】-【示例事项三】-【60%，待执行】
4.【模块C】-【示例事项四】-【0%，未开发】
5.【模块A】-【示例事项五】-【100%，已提交】
6.【模块B】-【示例事项六】-【100%，已提交】
7.【模块C】-【示例事项七】-【100%，已提交】
8.【模块B】-【示例事项八】-【100%，已提交】
9.【模块A】-【示例事项九】-【60%，另有未提交改动，待整理】
```

前 4 条是**原样承继**（昨日未完成），后 5 条是模型把当天提交**翻译成业务语言**的结果——
注意 9 条里**没有一个**分支名、scope、文件名，模型还自己从"未提交改动"推断出"待整理"。

弹窗打开时会自动跑这一次（`draftOnOpen`），所以到点看到的就是草稿而不是空框；
失败（没配 key / 网络不通）会退回"只用承继项预填"并说明原因，不会白屏。
想关掉：`--no-draft` 或配置里 `draftOnOpen: false`。

> ⚠️ 如果目标日报**已经存在**，弹窗按"已有内容优先"预填，不会用草稿覆盖已定稿的东西；
> 想用草稿就点「重新生成草稿」（它会问一次再覆盖编辑框）。

## 配置

### 本机配置：`daily-report.config.json`（推荐改这里）

放在插件根目录，改它**不需要动 DSH profile、不需要重启**。带密钥，已在 `.gitignore` 里。

```jsonc
{
  "reportRoot": "D:\\reports\\daily_reports",          // 必填，没有默认值
  "gitRepo": "D:\\repos\\your-repo",
  "gitMaxCommits": 40,
  "itemSoftChars": 60,
  "draftOnOpen": true,
  "llm": {
    "apiKey": "",                                  // 留空则读环境变量
    "baseUrl": "https://api.deepseek.com/v1",
    "model": "deepseek-flash",
    "temperature": 0.3,
    "maxTokens": 2000,
    "timeoutMs": 120000
  }
}
```

**apiKey 的取值顺序**：`config.llm.apiKey` → 环境变量 `DSH_DAILY_REPORT_API_KEY` → `DEEPSEEK_API_KEY` → 本文件。
本机 DSH 的 key 存在 `~/.dsh/.credentials.yaml` 的 `refs.DEEPSEEK_API_KEY`（明文），可直接抄过来。
共享仓库时请改用环境变量，别把 key 提上去。

### 部署配置：profile 的 `cordis.patch.yml`

这些键也能写在 profile 的行里（优先级高于本文件），但 profile 在工作区外，改一次要权限，
所以**只建议放"与本机无关"的键**：

| 键 | 默认 | 说明 |
|---|---|---|
| `reportRoot` | `''`（**无默认值，必填**） | 日报根目录；其下按 `{yyyy-mm}` 建子目录。未配置时 `daily_report` / CLI 会报错终止 |
| `itemSoftChars` | `60` | 单条**建议**上限（只提示）。硬上限 120 字与禁用词表**不可配置** |
| `inlinePendingItems` | `true` | 证据里是否附带上一份的未完成事项 |
| `gitRepo` | `''` | git 仓库；留空按 `reportRoot` 反推（祖父目录） |
| `gitRepos` | `[]` | 多个 git 仓库（优先于 `gitRepo`；空则回落到它/反推） |
| `gitAuthor` | `''` | 提交作者过滤（`git --author`，邮箱或姓名）；留空读各仓库 `user.email` |
| `gitMaxCommits` | `40` | 证据里最多列几条提交 |
| `includeGitEvidence` | `true` | 是否取 git 证据 |
| `includeDirectoryEvidence` | `false` | 是否取「目录素材」证据 |
| `directoryPath` | `''` | 素材目录 |
| `directoryPaths` | `[]` | 多个素材目录（优先于 `directoryPath`） |
| `directoryMatch` | `'created'` | 当日判定：`created` 创建时间 / `modified` 修改时间 |
| `directoryMaxDepth` | `3` | 素材目录递归层数 |
| `directoryMaxFiles` | `40` | 一次最多纳入多少条素材 |
| `directoryReadImages` | `true` | 是否用大模型识别图片内容 |
| `directoryMaxImages` | `6` | 一次最多识别多少张图片 |
| `directoryTextChars` | `800` | 每个文本文件最多摘录多少字符 |
| `includeSessionEvidence` | `false` | 是否取「DSH 会话」证据（第一参考来源） |
| `sessionWorkspaceIds` | `[]` | 勾选的工作区 id（自动取这些工作区在目标日期有消息的会话） |
| `sessionIds` | `[]` | 旧版逐会话勾选（已弃用，保留兼容；新代码不使用） |
| `sessionMaxChars` | `3000` | 每个会话最多摘录多少字符 |
| `sessionMaxSessions` | `8` | 一次最多纳入多少个会话 |
| `reportTemplate` | 标准两段式模板（`src/config.ts` 的 `DEFAULT_REPORT_TEMPLATE`） | 日报格式模板（占位符文本，必须包含 `{{items}}`） |
| `includePromptGuidance` | `true` | 是否注册自带的日报口径系统提示 |
| `draftOnOpen` | `true` | 弹窗打开时是否自动生成 AI 草稿 |

⚠️ 执行期兜底仍在 `resolveDailyConfig` 里（CLI 不经过 DSH 的 schema 解析）；
改默认值时 `src/config.ts` 的 schema 默认值与兜底字面量要一起改（`reportRoot` 没有默认值，必须显式配置）。

DSH 0.3 起，`reportRoot` / git 相关 / 目录素材 / 会话素材这些可编辑字段都声明为
`.volatile()`，所以设置页可编辑、改后免重启；其余字段仍是普通配置。

### 提示词在哪

生成草稿的提示词在 `src/daily.ts` 的 `draftPrompt()`——**用 TS 写，不在 Python 里**。
它内嵌了通用模拟样例（如 `【模块A】-【示例事项】-【100%，已完成】`），
以及禁令清单（分支名/scope/文件名/堆栈）。要调文风就改这一个函数。

## git 证据怎么取的（三个实测坑）

1. **不用管道**：本机沙箱下 `spawnSync git EPERM`（管道 stdio 被拒）。改为把子进程 stdout
   接到**临时文件的文件描述符**（`stdio: ['ignore', fd, 'ignore']`），再读文件。
2. **拆成两次 `git log`**：`%s` 在 PR 合并提交上会很长，git 会把标题**折行**输出；
   一次调用时无法把折行续行与文件路径区分开（实测把半句标题算成了"改动文件"）。
   所以一次只取元数据、一次只取文件清单，按 hash 合并。
3. **按作者过滤**：个人日报只归纳自己的提交（默认取仓库 `user.email`）。
   过滤后一条都没有时**退一步**给全仓库当天的提交，并标注「含他人提交」——
   报"当天无提交"会让用户以为白干一天，比给多更糟。

## 构建与装载

```powershell
node ..\scripts\pnpm.mjs -C yxl-dsh-daily-report install
node ..\scripts\pnpm.mjs -C yxl-dsh-daily-report typecheck
node ..\scripts\pnpm.mjs -C yxl-dsh-daily-report build      # 产出 lib/index.js、lib/cli.js 与 lib/client.js
node yxl-dsh-daily-report\scripts\smoke.mjs
```

`build` = `tsdown`（host 两个入口）+ `node scripts/build-client.mjs`（把 `client/client.js`
复制成 `lib/client.js`，在 vm 里校验 `window.__ModuleLoader__.load({id, factory})` 的 id 必须等于包名）。
冒烟脚本同样会用沙箱执行 client bundle，避免「普通 ESM」那种会让整个客户端模块图组装失败的写法。

`lib/` 已随仓库入库，GitHub 安装（`pnpm add https://github.com/yxl57004988/yxl-dsh-daily-report`）
直接使用产物，不需要在安装期跑构建脚本；因此 `package.json` 不配置 `prepare` / `postinstall`
生命周期钩子（否则 pnpm 12 的 `allowBuilds` 策略会拦截 Git 依赖安装）。改源码后手动跑上面的 `build` 即可。

装着 `engines.dsh` 的版本已改成 `^0.3.0-rc.5`，peer/dev 依赖也对齐到 DSH 0.3.0-rc.5 的
`dsh-tools` 与 cordis 4.2.1。DSH 0.3 下改 `name` 的 `?v=` 不保证会重新 import 模块（实测），
最稳的免重启方式是用插件管理把该行禁用再启用（`plugin_manager set_plugin`，或 设置 → 插件 里的开关）。

产物有两个入口，**刻意如此**：

| 产物 | 谁用 |
|---|---|
| `lib/index.js` | DSH Loader（`package.json` 的 `main`） |
| `lib/cli.js` | 定时弹窗与外部脚本（`outline` / `write` / `check` / `submit-text`） |

CLI 不进 `exports`，DSH 永远不会 import 它，所以它读 argv/stdin 的顶层副作用不会在插件加载时触发。

免重启热加载（写进 profile 的 patch，见仓库 README）：

```yaml
- insert:
    - id: yxl-dsh-daily-report
      name: 'file:///D:/www/dsh-plugins/yxl-dsh-daily-report/lib/index.js'
```

## 整条流水线：从零到跑通

三段各自独立，可单独用：

```
① 证据 → 正文       DSH 里说「写日报」
                    daily_report(无 content)  ──▶ 承继清单 + 当天 git 提交（不写盘）
                    ──▶ 模型按自带口径归纳 ──▶ 展示给你确认 ──▶ daily_report(content) 落盘

② 定时 → 人工确认    计划任务（工作日 18:30）──▶ tools\daily-report-popup.ps1
                    ──▶ Python 弹窗（预填承继项）──▶ 你改/确认 ──▶ lib\cli.js 落盘

③ 环境自检          tools\setup.ps1 -CheckOnly
```

① 和 ② 的校验与落盘走的是**同一份编译产物**（`src/daily.ts` → `lib/`），不存在两套判定。

### 一条命令装齐

```powershell
cd D:\www\dsh-plugins\yxl-dsh-daily-report
powershell -NoProfile -ExecutionPolicy Bypass -File tools\setup.ps1 -RegisterTask -CreateShortcut
```

它按顺序做：构建（install/typecheck/build）→ 冒烟 → 检查 Python/tkinter →
打印最近一份日报与承继候选 → 检查当天 git 证据 → **刷新 profile patch 里的 `?v=`**
（不换时间戳的话 Node 会复用 ESM 缓存，改了代码也不生效）→ 注册计划任务 → 建开始菜单快捷方式。

| 参数 | 作用 |
|---|---|
| `-CheckOnly` | 只自检（构建 + 冒烟 + 环境 + 证据 + 挂载），不注册任务、不建快捷方式 |
| `-RegisterTask` | 注册计划任务（工作日定点唤起弹窗） |
| `-CreateShortcut` | 开始菜单建「日报确认」（`-Force`，用于调休/补交） |
| `-Time 17:30` | 改触发时刻（默认 `18:30`） |
| `-Profile <名>` | 改挂载的目标 profile（默认 `web`） |
| `-SkipBuild` | 产物已最新时跳过构建 |
| `-Uninstall` | 删计划任务与快捷方式（**不动**插件代码与历史日报） |

> profile 的 `cordis.patch.yml` 在工作区外，普通权限下**写不进去**（脚本会明确报出来并
> 打印该行长什么样）。这一步要你自己在终端跑，或用管理员终端跑。

### 每天的日常用法

| 场景 | 命令 / 操作 |
|---|---|
| **一键生成**（最省事） | `node lib\cli.js draft --save` —— 取证 + 调模型归纳 + 落盘，一条命令 |
| 在 DSH 里写（可对话调整） | 对我说「写今天的日报」→ 我取证、归纳、**展示正文**→ 你确认 → 落盘 |
| 弹窗确认（到点自动） | 计划任务 → 弹窗（已在勾选 AI 草稿）→ 你改 → 确认 |
| 只看草稿不落盘 | `node lib\cli.js draft` |
| 只看承继与 git 证据 | `python tools\daily-report-popup.py --check` |
| 只想手动弹窗 | `python tools\daily-report-popup.py`（不受节流） |
| 弹窗但不要 AI 草稿 | `python tools\daily-report-popup.py --no-draft` |
| 开始菜单 | 点「日报确认」= 包装脚本 `-Force`（忽略周末与节流） |
| 跑计划任务本身 | `Start-ScheduledTask -TaskName 'DSH-DailyReport-Popup'`（**走节流**） |
| 强制清节流 | 删掉脚本的状态文件（路径见 `tools\daily-report-popup.ps1` 顶部变量） |
| 看日志 | 计划任务脚本写入的日志（路径见脚本顶部变量） |
| 撤销定时 | `tools\setup.ps1 -Uninstall` |

### 为什么"git 自动写入"不是 git 钩子

没有用 `post-commit` 之类的钩子——**提交时写日报会把一件没做完的事拆成十几条**，
而且当天最后一次提交之后的工作（以及未提交的改动）会漏掉。所以设计成
**按天汇总**：你要日报时，插件去读当天（按作者过滤）的全部提交 + 未提交改动数，
由模型归纳成条目。未提交的改动也在证据里，这是钩子做不到的。

## 定时确认弹窗（细节）

```powershell
# 只读自检（不弹窗）：看承继项与 git 证据
python tools\daily-report-popup.py --check

# 立即弹窗（忽略周末与节流）
powershell -NoProfile -ExecutionPolicy Bypass -File tools\daily-report-popup.ps1 -Force

# 模拟计划任务（不真正弹窗，只写日志）
powershell -NoProfile -ExecutionPolicy Bypass -File tools\daily-report-popup.ps1 -DryRun -Force
```

弹窗分工（**刻意的**）：Python 只做壳（收集输入、显示回执），
格式校验、承继解析、落盘全部回调 `lib/cli.js`。
这样弹窗与 DSH 工具用同一份判定，不会出现"弹窗说合规、工具说超标"。

### 计划任务（本机已装）

```powershell
# 查状态
schtasks /Query /TN "DSH-DailyReport-Popup" /FO LIST
# 或
Get-ScheduledTaskInfo -TaskName 'DSH-DailyReport-Popup'
```

实测注册结果（2026-10-08）：

```
TaskName:      \DSH-DailyReport-Popup
Next Run Time: 2026/10/8 18:30:00
Status:        Ready
```

动作是 `powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File <插件>\tools\daily-report-popup.ps1`。

**装到别的机器**时用 `tools\setup.ps1 -RegisterTask`；或手工：

```powershell
$plugin = 'D:\www\dsh-plugins\yxl-dsh-daily-report'
$action  = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$plugin\tools\daily-report-popup.ps1`""
$trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Tuesday,Wednesday,Thursday,Friday -At '18:30'
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -DontStopOnIdleEnd
Register-ScheduledTask -TaskName 'DSH-DailyReport-Popup' -Action $action -Trigger $trigger `
  -Settings $settings -Description '工作日 18:30 弹出日报确认框'
```

- **`-ExecutionPolicy Bypass` 不能省**：本机执行策略是 `Restricted`，`.ps1` 直接被拒。
- `-WindowStyle Hidden` 只隐藏那个 powershell 宿主窗口，Python 弹窗照常出现。
- ⚠️ 查任务注意：本机沙箱下 `schtasks` **恒定报** `ERROR: The system cannot find the path
  specified`，**连存在的任务也查不到**——别把这个报错当成"任务不存在"的证据（我踩过）。
  要么在非沙箱终端里查。
- 手工触发 `Start-ScheduledTask` **会走 1 小时节流**；想立刻弹窗直接跑
  `python tools\daily-report-popup.py` 或点开始菜单快捷方式。

### 编码要求（踩过就报语法错）

`tools\daily-report-popup.ps1` 必须存为 **UTF-8 with BOM**。
PowerShell 5.1 在没有 BOM 时按 ANSI(cp936) 解析，中文注释会触发语法错误。
另外**不要用 `??`**（PS7 才有）：5.1 会报 `Unexpected token '??'`。校验方法：

```powershell
$errors = $null
[System.Management.Automation.Language.Parser]::ParseFile('<脚本路径>', [ref]$null, [ref]$errors)
$errors.Count   # 0 才算过
```

## 结构

| 文件 | 作用 |
|---|---|
| `src/index.ts` | host 半边：注册 `daily_report` 工具 + 日报口径提示段 |
| `src/daily.ts` | 纯逻辑：路径推导、格式校验、承继解析、git 证据、落盘 |
| `src/directory.ts` | 目录素材：当日扫描、文本摘录、图片描述（视觉大模型 + 缓存）、渲染 |
| `src/cli.ts` | 命令行入口：`outline` / `write` / `check` / `submit-text` |
| `src/config.ts` | schemastery 配置 schema 与执行期兜底 |
| `client/client.js` | 浏览器半边（lazy-CJS）：`settings.section` 的「日报」设置页 |
| `scripts/build-client.mjs` | 把 `client/client.js` 复制到 `lib/client.js` 并在 vm 里校验 id/导出 |
| `tools/daily-report-popup.py` | 定时确认弹窗（tkinter）；校验与落盘回调 `lib/cli.js` |
| `tools/daily-report-popup.ps1` | 计划任务的入口：判周末、节流、记日志、唤起弹窗 |
| `tools/setup.ps1` | 一键部署/自检/卸载：构建 → 冒烟 → 环境 → 证据 → 挂载 → 任务 → 快捷方式 |
| `cordis.patch.yml` | 组合包层：profile 的 `dsh.profile.bundles` 列出本包时应用 |
| `cordis.overlay.yml` | 开发期 overlay，直连 `lib/index.js`，不写进任何 profile |
| `scripts/smoke.mjs` | 产物冒烟校验：只 import 产物、不起子进程，本机可跑 |

## 待办

- 定时 watch 脚本仍只按 **git 提交变化** 触发：
  开了「目录素材」后，如果当天没有 git 提交，每小时的任务还不会因为目录里出现新素材而重跑 draft。
  要全自动，需要把 `outline.directoryText` 的指纹也放进它的状态文件。
- 会话素材目前只在 DSH host 的 `daily_report` 里生效；独立 `lib/cli.js` 的 `outline/draft` 还不读会话。
