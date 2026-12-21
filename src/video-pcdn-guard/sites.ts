import { createGuard, findIceHost, type Page } from "./guard.ts";
import { isHuyaP2pSlice, monitorHuyaSlices } from "./huya-monitor.ts";
import { monitorRtcUploads } from "./rtc-diagnostics.ts";
import { createStatusMenu } from "./status.ts";

function registerStatusMenu(
  page: Page,
  label: string,
  status: Parameters<typeof createStatusMenu>[2],
  options: Parameters<typeof createStatusMenu>[3] = {},
) {
  if (page.top !== page) return;
  const key = `rtc-diagnostics:${page.location.hostname}`;
  const enabled = GM_getValue<unknown>(key, false) === true;
  GM_registerMenuCommand(
    "Video PCDN Guard：查看本页状态",
    createStatusMenu(page, label, status, {
      ...options,
      rtc: enabled ? monitorRtcUploads(page) : undefined,
    }),
  );
  GM_registerMenuCommand(
    `${enabled ? "关闭" : "开启"} WebRTC 上传诊断并刷新`,
    () => {
      GM_setValue(key, !enabled);
      page.location.reload();
    },
  );
}

function setupSite(page: Page, id: string, label: string) {
  const key = `enabled:${id}`;
  const enabled = GM_getValue(key, true) === true;
  const guard = enabled ? createGuard(page, label) : undefined;

  function registerMenus(observe?: () => string) {
    if (page.top !== page) return;
    registerStatusMenu(page, label, guard?.status, { observe });
    GM_registerMenuCommand(
      `${label}：${enabled ? "停用" : "启用"}PCDN 保护并刷新`,
      () => {
        GM_setValue(key, !enabled);
        page.location.reload();
      },
    );
  }

  return { guard, registerMenus };
}

function protectDouyu(page: Page) {
  const { guard, registerMenus } = setupSite(page, "douyu", "斗鱼");
  // Stop discovery before the player starts retrying peer connections.
  guard?.blockXhr(
    ({ hostname, pathname }) =>
      hostname === "sdkapi.douyucdn.cn" && pathname === "/p2p",
  );
  registerMenus();
}

function protectHuya(page: Page) {
  const { guard, registerMenus } = setupSite(page, "huya", "虎牙");
  if (guard) {
    // -ws.va.huya.com 和 wsapi.huya.com 是独立的弹幕/业务信令线路。
    const peer = /^\d+(?:-v6)?-server\.va\.huya\.com$/;
    guard.blockWebRTC((config) =>
      findIceHost(config, (host) => peer.test(host)),
    );
    guard.blockFetch(isHuyaP2pSlice);
  }
  registerMenus(
    page.top === page
      ? (monitorHuyaSlices(page) ?? (() => "浏览器不支持资源记录监测"))
      : undefined,
  );
}

function protectBilibili(page: Page) {
  const { guard, registerMenus } = setupSite(page, "bilibili", "哔哩哔哩");
  if (guard && page.location.hostname === "live.bilibili.com") {
    guard.blockWebRTC((config) =>
      findIceHost(config, (host) =>
        /^stun6?(?:-\d+)?\.chat\.bilibili\.com$/.test(host),
      ),
    );
    // B 站直播在 XHR send() 失败后可以继续用普通 CDN。
    guard.blockXhr(
      ({ hostname, pathname }) =>
        hostname === "api.live.bilibili.com" &&
        pathname === "/xlive/open-interface/v2/tracker/conf",
    );
    guard.blockWebSocket(
      ({ hostname }) =>
        hostname === "tracker.chat.bilibili.com" ||
        /^[a-z0-9-]+-ccc-live-tracker-\d+\.chat\.bilibili\.com$/.test(hostname),
    );
  } else if (guard) {
    guard.blockFetch(
      ({ hostname, pathname }) =>
        hostname === "api.bilibili.com" && pathname === "/x/pd-proxy/tracker",
    );
    guard.blockWebSocket(
      ({ hostname, pathname }) =>
        hostname === "hw-edge-v2.solseed.cn" && pathname === "/webrtc",
    );
  }
  registerMenus();
}

export function protectCurrentSite(page: Page): void {
  switch (page.location.hostname) {
    case "www.douyu.com":
      protectDouyu(page);
      break;
    case "www.huya.com":
      protectHuya(page);
      break;
    case "www.bilibili.com":
    case "live.bilibili.com":
      protectBilibili(page);
      break;
    case "www.youtube.com":
      registerStatusMenu(page, "YouTube", undefined, {
        inactiveMessage: "尚无已实测的 PCDN 规则",
      });
      break;
  }
}
