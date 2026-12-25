# HLS Prefetch Boost

## Purpose

本脚本为任意网页（含嵌入 iframe）中的 [hls.js](https://github.com/video-dev/hls.js) 播放器提供更激进的前向缓冲与后台并发分片预取，重点提升跨境 CDN 流畅度与频繁快进（seek）时的响应速度。

核心机制：
1. 在 `document-start` 阶段通过不可枚举属性拦截 `window.Hls` 构造函数，在 `new Hls(config)` 时合并更激进的缓冲与重试参数（扩大前向缓冲与字节上限、及时清理后向缓冲、开启起始分片预取）。
2. 为每个 `Hls` 实例挂载独立的 `FragmentPrefetchCache` 与自定义 `fLoader`：监听 `LEVEL_LOADED` 获取分片列表，在后台以最多 3 路并发持续预取当前播放位置之后 180 秒内的分片到 JS 内存（默认上限 150MB）。
3. 监听绑定媒体元素的 `seeking` / `seeked` / `timeupdate` 事件：快进时立刻以新播放位置重排预取队列，保留仍落在新窗口内的在途请求，淘汰窗口外请求与已跳过的历史分片。

## Module boundaries

- `main.ts`：在页面启动时安装全局 `window.Hls` 拦截。
- `prefetch-cache.ts`：纯内存并发分片预取与淘汰引擎（支持并发限制、快进重排、在途请求复用、429/503 指数退避、销毁清理）。
- `hls-prefetch-boost.ts`：封装 `hls.js` 配置合并、自定义 `fLoader` 包装、实例事件绑定与 `window.Hls` 构造函数代理。
- `hls-prefetch-boost.test.ts`：覆盖预取缓存、并发与退避、快进窗口重排、`fLoader` 命中与回退、`window.Hls` 拦截及非 HLS 页面零副作用。
- `userscript.config.ts`：本脚本 metadata、入口和构建输出的唯一来源。

脚本无需持久化配置或跨域特权，保持 `@grant none` 最小权限；因为大量站点通过 `<iframe>` 嵌入播放器，metadata 不得添加 `@noframes`。

## Integration notes

- 通用匹配范围为 `*://*/*`，`window.Hls` 属性拦截默认设为不可枚举（`enumerable: false`），不启动轮询或 `MutationObserver`，避免影响非 `hls.js` 页面。
- `fLoader` 仅拦截普通 `arraybuffer` 分片请求，自动跳过带 `rangeStart`/`rangeEnd`（byte-range HLS）的请求；后台预取失败时无缝回退至原始 `BaseLoader`，不破坏播放器自带容错逻辑。
- 分片被 `hls.js` 消费后立即从 JS 缓存移除，避免与浏览器 MSE `SourceBuffer` 产生双份内存占用。

## Release checklist

1. 行为变化时更新 `userscript.config.ts` 中的 `@version`。
2. 运行 `pnpm format` 和 `pnpm check`。
3. 检查 `dist/hls-prefetch-boost.user.js` 的 metadata、权限与目标匹配规则（确认无 `@noframes`）。
4. 提交源码、测试、文档和构建产物。
