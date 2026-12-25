import { defineConfig } from 'tsdown'

/**
 * DSH 加载的是 package.json 的 `main` / `exports`，不是源码目录，
 * 因此构建必须产出 lib/index.js（host 半边）。
 *
 * 这里**有两个入口**：
 *   * `src/index.ts` → `lib/index.js`：DSH 插件（Loader 按 package.json 加载）；
 *   * `src/cli.ts`   → `lib/cli.js`：命令行半边，供定时弹窗与外部脚本调用。
 *
 * 两者共用 `src/daily.ts` 的校验与落盘逻辑——**这是刻意的**：弹窗若自己实现
 * 一遍格式校验，就会出现两套判定（DSH 工具说合规、弹窗说超标）。CLI 不进
 * `exports`，DSH 永远不会 import 它，所以它的顶层副作用（读 argv/stdin）
 * 不会在插件加载时被触发。
 *
 * 关于浏览器半边：客户端 bundle 不能是普通 ESM——宿主侧的 client-modules
 * 要求它自带 `window.__ModuleLoader__.load({id, factory})` 包装（lazy CJS 表）。
 * 本插件不含客户端半边，否则会在 Web UI 启动时让整张客户端模块图组装失败
 * （报错形如 "bundle ... loaded without registering ..."）。
 */
export default defineConfig({
  entry: ['src/index.ts', 'src/cli.ts'],
  outDir: 'lib',
  format: 'esm',
  platform: 'node',
  dts: true,
  clean: true,
  sourcemap: true,
  outputOptions: {
    // 两个入口共享 src/daily.ts，rolldown 会把公共部分提成 chunk。
    // 给它一个**稳定且不冲突**的名字：默认的 `daily-<hash>.js` 一旦变了，
    // 计划任务里写死的 cli.js 不受影响，但人工排查时很难认；
    // 更关键的是别让它落到 `index.js` / `cli.js` 这两个 loader 要用的名字上。
    chunkFileNames: 'shared-[hash].js',
  },
  // 注意：**不要**在这里给 cli.js 加 shebang banner。产物自己已经带了
  // （构建日志里的 "Granting execute permission to lib\\cli.js"），
  // 两边都加会得到两个 shebang，直接语法错误（实测 DUPLICATE_SHEBANG）。
  outExtensions: () => ({ js: '.js', dts: '.d.ts' }),
})
