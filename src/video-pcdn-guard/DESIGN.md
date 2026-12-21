# Video PCDN Guard Design

按站点和调用用途拦截。HTTP 缓存、P2P 发现、视频分发和弹幕可以共用域名；主机名中出现 `p2p`、`mcdn` 或页面创建 WebRTC 连接，都不能单独证明它在分发视频。规则准入见 [AGENTS.md](AGENTS.md#evidence-first)。

## Playback evidence

2026-12-21，Chrome 159.0.8154.112、Violentmonkey 2.50.0，使用未登录的测试配置。对比关闭保护与安装构建产物后的请求、WebRTC 和播放进度。隔离验证只在测试产物中关闭其他拦截，仍由真实播放器发起请求。

| 平台与样本                              | 自然触发与拦截结果                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 虎牙 `660000`、`660006`                 | 玩家进房后，播放器请求 `p2p.huya.com` 子域下的 `/huyalive/*.slice`，并使用 `数字[-v6]-server.va.huya.com` 做 WebRTC 探测；开启保护曾分别命中 fetch 和 WebRTC，普通 FLV 仍播放，`chat-*.slice` 和弹幕连接仍保留。`660006` 有切片转到 `bytefcdnrd.com`，开启后未再发出对应切片请求；同域后缀也用于普通 FLV。`natchecker.huya.com/webrtc` 在基线随 WebRTC 探测出现，开启现有规则后未观察到残留。 |
| B 站点播 `BV1h7mfzQEAV`、`BV1BAUYzFE5e` | 播放器 fetch `api.bilibili.com/x/pd-proxy/tracker`，随后连接 `hw-edge-v2.solseed.cn/webrtc`；基线曾出现 `receiveDataChannel`。完整保护命中 fetch；在测试产物放行 fetch 后，两个样本都命中 WebSocket 并继续播放。`mcdn.bilivideo.cn` 子域的 `.m4s` 返回 HTTP 206，是观察到的媒体下载路径，保留。                                                                                               |
| B 站直播 `55`（基线另看 `6`）           | 基线有 tracker 配置 XHR、`*-ccc-live-tracker-*.chat.bilibili.com` 信令，以及 `MisakaNetwork-NAT-Check` 和 `misaka-denpa` 对应的 `stun[6][-数字].chat.bilibili.com`。完整保护命中配置 XHR 和备用 `tracker.chat.bilibili.com`；分别放行配置及其他规则后，也实测命中主 tracker 和 WebRTC。直播继续播放，`live-comet` 弹幕连接保留。                                                              |
| 斗鱼 `6588`、`9999`、`9998641`          | `6588` 的基线一次自然发出 `sdkapi.douyucdn.cn/p2p` XHR。页面加载的 `dyp2pxp2p` / `dyp2pzl` SDK 将其用于取得分发配置；当时只观察到 `stun:0` 能力检测，未确认对等传输。安装候选版后多次观察到正常 FLV 和 `danmuproxy.douyu.com`，但当时未再次触发该 XHR，未用于验证拦截后的播放回退。                                                                                                           |
| YouTube `aqz-KE-bpKQ`                   | 样本通过 `googlevideo.com` 播放，未观察到视频 PCDN。验证状态菜单可打开、原生 WebRTC 可用、视频继续播放，因此仅显示状态。                                                                                                                                                                                                                                                                      |

同日用已登录的 Chrome 配置复测斗鱼 `3830391`。直播继续播放时，同一批 8 条配置了 `srflx.douyucdn.cn` 的直连 DataChannel 在 6.5 秒内发送 772,619 B、接收 2,002,917 B。新开同房间的基线也复现了 `sdkapi.douyucdn.cn/p2p` XHR POST、对等流量和 `danmuproxy.douyu.com` 弹幕帧。ICE 服务名是建连信号，并非数据的对端地址。

同网址的隔离实验中，直接阻止该 ICE 服务可消除已观察到的 DataChannel 活动，但约 33 秒内命中 962 次，播放器反复尝试建连。单独在 XHR `send()` 拦截 `/p2p` 分发配置时，命中 6 次，采样期间没有建立 DataChannel；直播推进约 38 秒，CDN 的 FLV 响应继续传输，`danmuproxy.douyu.com` 持续收到帧。因此只保留上游 XHR 规则。

## Passive detection

虎牙状态面板通过 Resource Timing 观察 `fetch` 视频切片。普通 `/huyalive/*.slice` 与基线里观察到的 `bytefcdnrd.com/<P2P 主机>/huyalive/*.slice` 均可提示；排除聊天切片和普通 FLV。浏览器可能只记录重定向前的 URL，也看不到所有请求、WebRTC 或 Worker 自己发出的请求。提示只记录可见特征，不推断实际对等传输，也不影响拦截决策。

WebRTC 上传诊断开启后，每约 2 秒采样主文档的 WebRTC DataChannel 计数。选中的 ICE 路径有 `relay` 端点时显示 TURN 中继，候选类型不可读时显示路径未知。首末有增量的采样间隔不是连续上传时长；关闭过快的连接可能漏记。不统计 HTTP 上传、音视频轨道、Worker 或内嵌页面，也不从发送字节推断内容。

## Reference comparison

对照 2026-12-21 下载的 [Greasy Fork 574129 v3.0.0 源码](https://greasyfork.org/zh-CN/scripts/574129/code)和 [DouyuEx-RL v2026.12.19.01 源码](https://greasyfork.org/zh-CN/scripts/595575/code)。
- **574129** 默认在匹配站点禁用全部 `RTCPeerConnection`，另有跨站域名表和 B 站三个 SDK 全局构造器拦截。虎牙规则按整个 `p2p.huya.com` 域匹配，不能区分已观察到的媒体与聊天切片；B 站的 `mcdn` 命中的是实测 HTTP 媒体线路。测试中三个 B 站 SDK 全局名没有出现，点播与直播已有确认的启动入口，因此不加全局构造器拦截。
- **DouyuEx-RL** 启用选项后，用返回失败状态的替身替换斗鱼页 WebRTC 构造器，无法区分 `stun:0` 能力检测与实际分发。574129 的域名表包含 `sdkapi.douyucdn.cn`；本脚本只拦该主机的 `/p2p` 配置入口。`p2plog`、`p2perrorlog` 是 SDK 遥测，`dotcounter` 实测为 `/deliver/fish2`，不作为分发入口拦截。

## Pending evidence

- 斗鱼：`p2p-*` 切片与其他 STUN 和信令未完成独立验证。`sdkapi-unity.douyucdn.cn/*.xs` 有真实请求，但用途未确认。这些候选均不进入生产规则。
- 虎牙：此前播放器实验出现过 `.pstream`，本轮基线与只保留该规则的隔离样本都未复现其命中；播放器也会连 `数字-server.va.huya.com/`，但未确认这个根路径连接的具体用途。
- B 站：`*-pcdn-*.biliapi.net`、`*-p2p-*.chat.bilibili.com` 和点播 `*-web-player-tracker.biliapi.net` 未在复测样本中完成运行验证。独立嵌入页也没有已验证的规则，因此不声明注入范围。

直播线路与点播分发会随地区、房间、账号和站点实验变化。没有命中的样本只说明本次未观察到该行为，不能外推为平台永久不使用 PCDN。
