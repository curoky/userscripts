import { normalizeHostname, type Page } from "./guard.ts";

function videoSlice(path: string): boolean {
  return (
    path.startsWith("/huyalive/") &&
    !path.startsWith("/huyalive/chat-") &&
    path.endsWith(".slice")
  );
}

function within(host: string, domain: string): boolean {
  host = normalizeHostname(host);
  return host === domain || host.endsWith(`.${domain}`);
}

export function isHuyaP2pSlice(url: URL): boolean {
  return within(url.hostname, "p2p.huya.com") && videoSlice(url.pathname);
}

export function huyaSliceSignal(url: URL): "known" | "uncovered" | undefined {
  if (url.protocol !== "http:" && url.protocol !== "https:") return;
  if (isHuyaP2pSlice(url)) return "known";
  if (videoSlice(url.pathname)) return "uncovered";

  // The live player can reuse a CDN URL that embeds the original P2P hostname.
  if (!within(url.hostname, "bytefcdnrd.com")) return;
  const separator = url.pathname.indexOf("/", 1);
  if (
    separator > 0 &&
    within(url.pathname.slice(1, separator), "p2p.huya.com") &&
    videoSlice(url.pathname.slice(separator))
  ) {
    return "uncovered";
  }
}

export function monitorHuyaSlices(page: Page): (() => string) | undefined {
  if (!page.PerformanceObserver?.supportedEntryTypes.includes("resource"))
    return;

  let known = 0;
  let uncovered = 0;
  const hosts = new Set<string>();
  const observer = new page.PerformanceObserver((list) => {
    for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
      if (entry.initiatorType !== "fetch") continue;
      const url = page.URL.parse(entry.name);
      if (!url) continue;
      const signal = huyaSliceSignal(url);
      if (signal === "known") known++;
      else if (signal === "uncovered") {
        uncovered++;
        if (hosts.size < 5) hosts.add(url.hostname);
      }
    }
  });
  observer.observe({ type: "resource", buffered: true });

  return () => {
    if (!known && !uncovered) return "未观察到虎牙视频切片特征";
    const signals: string[] = [];
    if (uncovered) {
      signals.push(
        `疑似未覆盖的视频切片：${uncovered} 条（${[...hosts].join("、")}）`,
      );
    }
    if (known) signals.push(`已知 P2P 域的视频切片记录：${known} 条`);
    return signals.join("；");
  };
}
