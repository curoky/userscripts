import type { Page } from "./guard.ts";

function connectionType(peer: RTCPeerConnection): string {
  try {
    const pair = peer.sctp?.transport.iceTransport.getSelectedCandidatePair?.();
    if (pair?.local.type && pair.remote.type) {
      return pair.local.type === "relay" || pair.remote.type === "relay"
        ? "TURN 中继"
        : "直连";
    }
  } catch {
    // Route metadata is optional and must never affect byte accounting.
  }
  return "路径未知";
}

export function monitorRtcUploads(page: Page): () => string {
  const native = page.RTCPeerConnection;
  if (typeof native?.prototype?.getStats !== "function")
    return () => "当前页面无法读取 WebRTC 统计";

  const peers = new Map<RTCPeerConnection, Map<string, number>>();
  const paths = new Set<string>();
  let timer: number | undefined;
  let polling = false;
  let observed = 0;
  let skipped = 0;
  let failures = 0;
  let total = 0;
  let lastDelta = 0;
  let firstSend: number | undefined;
  let lastSend = 0;

  async function poll() {
    if (polling) return;
    polling = true;
    try {
      const deltas = await Promise.all(
        Array.from(peers, async ([peer, previous]) => {
          try {
            const stats = await peer.getStats();
            let delta = 0;
            stats.forEach((entry) => {
              if (entry.type !== "data-channel") return;
              const bytes: unknown = entry.bytesSent;
              if (
                typeof bytes !== "number" ||
                !Number.isSafeInteger(bytes) ||
                bytes < 0
              )
                return;
              const last = previous.get(entry.id) ?? 0;
              if (bytes > last) {
                delta += bytes - last;
                previous.set(entry.id, bytes);
              }
            });
            if (delta) paths.add(connectionType(peer));
            return delta;
          } catch {
            failures++;
            return 0;
          } finally {
            if (peer.signalingState === "closed") peers.delete(peer);
          }
        }),
      );
      lastDelta = deltas.reduce((sum, bytes) => sum + bytes, 0);
      total += lastDelta;
      if (lastDelta) {
        lastSend = page.performance.now();
        firstSend ??= lastSend;
      }
      if (!peers.size) {
        page.clearInterval(timer);
        timer = undefined;
      }
    } finally {
      polling = false;
    }
  }

  const browser = page as Page & {
    webkitRTCPeerConnection?: typeof RTCPeerConnection;
  };
  const wrappers = new Map<
    typeof RTCPeerConnection,
    typeof RTCPeerConnection
  >();
  for (const key of ["RTCPeerConnection", "webkitRTCPeerConnection"] as const) {
    const ctor = browser[key];
    if (typeof ctor !== "function") continue;
    let wrapped = wrappers.get(ctor);
    if (!wrapped) {
      wrapped = new Proxy(ctor, {
        construct(target, args, newTarget) {
          const peer = Reflect.construct(
            target,
            args,
            newTarget,
          ) as RTCPeerConnection;
          if (peers.size >= 32) skipped++;
          else {
            observed++;
            peers.set(peer, new Map());
            timer ??= page.setInterval(() => void poll(), 2_000);
          }
          return peer;
        },
      });
      wrappers.set(ctor, wrapped);
    }
    browser[key] = wrapped;
  }

  return () => {
    if (!observed) return "已开启，尚未观察到可采样的连接";
    const result = [
      `已观察 ${observed} 条连接`,
      `DataChannel 累计发送 ${total.toLocaleString()} B`,
      `最近一轮新增 ${lastDelta.toLocaleString()} B`,
    ];
    if (firstSend !== undefined) {
      const span = Math.round((lastSend - firstSend) / 1000);
      result.push(
        span ? `首末有增量的采样相隔约 ${span} 秒` : "目前仅一轮采样发现上传",
        `发送路径：${[...paths].join("、")}`,
      );
    }
    if (skipped) result.push(`${skipped} 条连接超过采样上限`);
    if (failures) result.push(`${failures} 次统计读取失败`);
    return result.join("；");
  };
}
