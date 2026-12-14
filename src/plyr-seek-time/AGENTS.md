# Plyr Seek Time

## Purpose

本脚本将任意网页（含嵌入 iframe）中 [Plyr](https://plyr.io/) 播放器的快进/快退步长统一覆写为 5 秒。

通过以下三层低开销机制覆盖全局 UMD 引入、前端打包内置以及延迟初始化等场景：
1. 在 `document-start` 阶段拦截 `window.Plyr` 构造函数及 `Plyr.setup`，在实例初始化前将 `seekTime`（及同时传入的 `rewindTime`）覆写为 `5`。
2. 在 `document` 上监听捕获阶段的 `ready` 事件，捕获不挂载 `window.Plyr` 的打包版或动态创建的 Plyr 实例并修补其 `config.seekTime` 及按钮提示文案。
3. 启动时兜底扫描页面上已挂载 `.plyr` 实例的媒体元素并原地修补。

## Module boundaries

- `main.ts`：在页面启动时安装全局拦截、注册 `ready` 捕获监听并执行一次既有实例兜底修补。
- `plyr-seek-time.ts`：封装选项覆写、`Plyr` 构造函数代理、`ready` 事件监听与既有实例修补逻辑。
- `plyr-seek-time.test.ts`：验证选项覆写、构造函数/`Plyr.setup` 拦截、捕获阶段 `ready` 事件修补、既有实例去重修补及非 Plyr 页面零副作用。
- `userscript.config.ts`：本脚本 metadata、入口和构建输出的唯一来源。

脚本无需持久化配置或网络请求，保持 `@grant none` 最小权限；因为大量站点通过 `<iframe>` 嵌入 Plyr 播放器，metadata 不得添加 `@noframes`。

## Plyr integration

- 通用匹配范围为 `*://*/*`，`window.Plyr` 属性拦截默认设为不可枚举（`enumerable: false`），且不启动轮询或 `MutationObserver`，避免影响非 Plyr 页面。
- `Plyr` 实例会挂在媒体元素或容器的 `.plyr` 属性上，快进（`forward`）与快退（`rewind`）均读取 `config.seekTime`。
- 初始化完成时，`Plyr` 会在媒体元素上派发不冒泡的 `CustomEvent("ready", { detail: { plyr } })`，捕获阶段监听器可在不依赖全局 `window.Plyr` 的前提下拿到实例。
- 原地修补按钮文案时，使用实例自身的 `config.i18n.rewind` / `config.i18n.fastForward` 模板替换 `{seektime}`，自动兼容不同语言本地化文案。

## Release checklist

1. 行为变化时更新 `userscript.config.ts` 中的 `@version`。
2. 运行 `pnpm format` 和 `pnpm check`。
3. 检查 `dist/plyr-seek-time.user.js` 的 metadata、权限与目标匹配规则（确认无 `@noframes`）。
4. 提交源码、测试、文档和构建产物。
