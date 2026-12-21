# Video PCDN Guard

## Scope

在斗鱼、虎牙和 B 站桌面网页的 `document-start` 阶段限制已实测的视频 PCDN；YouTube 只展示状态。`sites.ts` 中的平台函数决定拦截的 API 和匹配条件，`guard.ts` 包装页面 API 和记录命中。Violentmonkey 菜单按平台保存开关并刷新；B 站点播与直播共享开关。

## Evidence first

**实测是规则进入生产代码的前提。** 新增、扩大或保留一条拦截规则前，先在 Chrome 的真实页面捕获播放器自行发出的调用，核实它在 PCDN 分发中的用途，再用 Violentmonkey 安装构建产物，在同网络、同房间或视频验证真实命中、播放继续推进，以及普通媒体和相关弹幕线路保留。若上游拦截已阻止下游路径启动，单独验证下游规则有无额外收益。

参考脚本、SDK 静态代码和手动构造的请求只用于定位和回归，不能证明站点会走该路径。样本未命中只说明此次未观察到；未证实的候选留在 [DESIGN.md](DESIGN.md)，不进入生产规则。记录复测入口、日期、实际信号和开关前后结果，样本没有覆盖的站点或路径不得外推。

## Playback boundaries

- 斗鱼只拦 XHR 的分发配置入口，保留 WebRTC、正常媒体和弹幕。直接阻止下游 ICE 建连会使播放器频繁重试。
- 虎牙匹配 P2P 媒体切片与播放器的 ICE 端点，保留 `chat-` 切片、弹幕 WebSocket 和普通 FLV 线路。
- B 站只匹配已确认的 PCDN 发现和信令，不阻止 `mcdn.bilivideo.cn` 等 HTTP 媒体下载。
- YouTube 保留原生 API，状态面板显示没有已实测的规则。

脚本没有主动网络请求，不修改站点存储。拦截只覆盖匹配页面里的 API 调用，浏览器网络栈和独立 Worker 不在覆盖范围内。控制台只打印命中的机制与主机名。

Violentmonkey 菜单的「查看本页状态」展示平台开关、已安装规则和主文档内的累计拦截。统计只留在内存，保留前 20 组机制与主机名的明细，其余计入「其他命中」；刷新会清零，站内无刷新跳转保留累计值。

虎牙的 HTTP 监测独立于保护开关，只读主文档的 Resource Timing。观察到规则未覆盖的视频切片特征时只提示，最多列出 5 个域名；未观察到不是无 PCDN 的证据。其他平台暂无监测项。

WebRTC 上传诊断需按域名手动开启并刷新，与保护开关独立。它只跟踪主文档中新建且成功返回的连接，通过 `getStats()` 读取 DataChannel 发送字节；不记录 IP、信令内容或发送内容。诊断只提示，不用于判定或拦截 PCDN。

## Verification

运行 `pnpm check` 做代码回归；规则的真实页面验证按 [Evidence first](#evidence-first) 执行。用 DevTools 的 Network、Console 和 `chrome://webrtc-internals` 复查命中与播放，样本见 [DESIGN.md](DESIGN.md)。
