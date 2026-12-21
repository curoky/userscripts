// @vitest-environment node

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Page } from "./guard.ts";
import { protectCurrentSite } from "./sites.ts";

function makePage(url: string, enabled?: boolean) {
  vi.stubGlobal(
    "GM_getValue",
    (_key: string, defaultValue: boolean) => enabled ?? defaultValue,
  );
  const location = new URL(url);
  return {
    location,
    document: { baseURI: url },
    URL,
    Request,
    Promise,
    TypeError,
    DOMException,
    console: { debug: vi.fn() },
    fetch: vi.fn(async () => new Response()),
    RTCPeerConnection: class {
      setConfiguration(config: RTCConfiguration) {
        return config;
      }
    },
    XMLHttpRequest: class {
      private url = "";
      open(_method: string, url: string) {
        this.url = url;
      }
      send() {
        return this.url;
      }
    },
    WebSocket: class {
      constructor(readonly url: string) {}
    },
  } as unknown as Page;
}

function openPage(url: string, enabled?: boolean) {
  const page = makePage(url, enabled);
  protectCurrentSite(page);
  return page;
}

function ice(host: string): RTCConfiguration {
  return { iceServers: [{ urls: `stun:${host}:3478` }] };
}

afterEach(() => vi.unstubAllGlobals());

describe("PCDN endpoint selection", () => {
  it("checks the same URL that the native fetch, XHR and WebSocket receive", async () => {
    const huya = openPage("https://www.huya.com/660006");
    const slice = "https://tx.p2p.huya.com/huyalive/123.slice";
    const toSlice = vi.fn(() => slice);
    await expect(
      huya.fetch({ toString: toSlice } as unknown as string),
    ).rejects.toThrow("Video PCDN Guard blocked fetch");
    expect(toSlice).toHaveBeenCalledTimes(1);
    await expect(huya.fetch(new Request(slice))).rejects.toThrow(
      "Video PCDN Guard blocked fetch",
    );
    const flv = "https://hs.flv.huya.com/src/123.flv";
    const toFlv = vi.fn(() => flv);
    await expect(
      huya.fetch({ toString: toFlv } as unknown as string),
    ).resolves.toBeInstanceOf(Response);
    expect(toFlv).toHaveBeenCalledTimes(1);
    expect(huya.fetch).toHaveBeenLastCalledWith(flv);

    const request = new Request(flv, { headers: { Range: "bytes=0-1023" } });
    await expect(huya.fetch(request)).resolves.toBeInstanceOf(Response);
    expect(huya.fetch).toHaveBeenLastCalledWith(request);

    const bili = openPage("https://live.bilibili.com/55");
    const xhr = new bili.XMLHttpRequest();
    const toTracker = vi.fn(
      () =>
        "https://api.live.bilibili.com/xlive/open-interface/v2/tracker/conf",
    );
    xhr.open("GET", { toString: toTracker } as unknown as string);
    expect(() => xhr.send()).toThrow("Video PCDN Guard blocked XHR");
    expect(toTracker).toHaveBeenCalledTimes(1);
    const toSocket = vi.fn(() => "wss://tracker.chat.bilibili.com/");
    expect(
      () => new bili.WebSocket({ toString: toSocket } as unknown as string),
    ).toThrow("Video PCDN Guard blocked WebSocket");
    expect(toSocket).toHaveBeenCalledTimes(1);
  });

  it("separates Huya video slices and player ICE from chat and FLV", async () => {
    const page = openPage("https://www.huya.com/660006");
    await expect(
      page.fetch("https://tx1.p2p.huya.com/huyalive/123.slice?seq=1"),
    ).rejects.toThrow("Video PCDN Guard blocked fetch");
    for (const url of [
      "https://tx-dm.p2p.huya.com/huyalive/chat-123.slice",
      "https://hs.flv.huya.com/src/123.flv",
      "https://notp2p.huya.com/huyalive/123.slice",
    ]) {
      await expect(page.fetch(url)).resolves.toBeInstanceOf(Response);
    }
    expect(
      () => new page.RTCPeerConnection(ice("2426007613-v6-server.va.huya.com")),
    ).toThrow("Video PCDN Guard blocked WebRTC");
    expect(
      () => new page.WebSocket("wss://78e9939a-ws.va.huya.com/"),
    ).not.toThrow();
  });

  it("blocks Douyu PCDN discovery without blocking media or other connections", () => {
    const page = openPage("https://www.douyu.com/3830391");
    const xhr = new page.XMLHttpRequest();
    xhr.open("POST", "https://sdkapi.douyucdn.cn/p2p?from=web");
    expect(() => xhr.send()).toThrow("Video PCDN Guard blocked XHR");
    for (const url of [
      "https://huos3a.douyucdn2.cn/live/123.flv",
      "https://sdkapi-unity.douyucdn.cn/live/123.xs",
      "https://sdkapi.douyucdn.cn/p2p/get_txsecret",
    ]) {
      xhr.open("GET", url);
      expect(() => xhr.send()).not.toThrow();
    }
    expect(
      () => new page.WebSocket("wss://danmuproxy.douyu.com/"),
    ).not.toThrow();
    expect(
      () => new page.RTCPeerConnection(ice("srflx.douyucdn.cn")),
    ).not.toThrow();
  });

  it("allows Douyu PCDN discovery when protection is disabled", () => {
    const page = openPage("https://www.douyu.com/3830391", false);
    const xhr = new page.XMLHttpRequest();
    xhr.open("POST", "https://sdkapi.douyucdn.cn/p2p");
    expect(() => xhr.send()).not.toThrow();
  });

  it("distinguishes Bilibili trackers from media caches and chat", async () => {
    const page = openPage("https://www.bilibili.com/video/BV1h7mfzQEAV");
    await expect(
      page.fetch("https://api.bilibili.com/x/pd-proxy/tracker"),
    ).rejects.toThrow("Video PCDN Guard blocked fetch");
    for (const url of [
      "https://api.bilibili.com/x/player/wbi/playurl",
      "https://mcdn.bilivideo.cn/segment.m4s",
    ]) {
      await expect(page.fetch(url)).resolves.toBeInstanceOf(Response);
    }
    expect(
      () => new page.WebSocket("wss://hw-edge-v2.solseed.cn/webrtc"),
    ).toThrow("Video PCDN Guard blocked WebSocket");
  });

  it("limits Bilibili Live interception to observed tracker and ICE hosts", () => {
    const page = openPage("https://live.bilibili.com/55");
    for (const url of [
      "wss://cn-jsyz-ccc-live-tracker-02.chat.bilibili.com/",
      "wss://tracker.chat.bilibili.com/",
    ]) {
      expect(() => new page.WebSocket(url)).toThrow(
        "Video PCDN Guard blocked WebSocket",
      );
    }
    expect(
      () => new page.WebSocket("wss://zj-cn-live-comet.chat.bilibili.com/sub"),
    ).not.toThrow();
    const connection = new page.RTCPeerConnection();
    expect(() =>
      connection.setConfiguration(ice("stun6-2.chat.bilibili.com")),
    ).toThrow("Video PCDN Guard blocked WebRTC");
  });

  it.each([
    ["without a prototype", class Peer {}.bind(null)],
    ["without setConfiguration", class Peer {}],
  ])(
    "keeps Bilibili Live protection and menus when WebRTC is %s",
    (_shape, peer) => {
      const page = makePage("https://live.bilibili.com/22625383");
      Object.defineProperty(page, "top", { value: page });
      page.RTCPeerConnection = peer as unknown as typeof RTCPeerConnection;
      const register = vi.fn();
      vi.stubGlobal("GM_registerMenuCommand", register);
      vi.stubGlobal("GM_getValue", () => true);

      protectCurrentSite(page);

      expect(page.RTCPeerConnection).toBe(peer);
      expect(register).toHaveBeenCalledWith(
        "Video PCDN Guard：查看本页状态",
        expect.any(Function),
      );
      const xhr = new page.XMLHttpRequest();
      xhr.open(
        "GET",
        "https://api.live.bilibili.com/xlive/open-interface/v2/tracker/conf",
      );
      expect(() => xhr.send()).toThrow("Video PCDN Guard blocked XHR");
      expect(
        () => new page.WebSocket("wss://tracker.chat.bilibili.com/"),
      ).toThrow("Video PCDN Guard blocked WebSocket");
    },
  );

  it("blocks Bilibili Live tracker XHR at send and permits a later media request", () => {
    const page = openPage("https://live.bilibili.com/55");
    const xhr = new page.XMLHttpRequest();
    xhr.open(
      "GET",
      "https://api.live.bilibili.com/xlive/open-interface/v2/tracker/conf",
    );
    expect(() => xhr.send()).toThrow("Video PCDN Guard blocked XHR");
    xhr.open("GET", "https://mcdn.bilivideo.cn/segment.m4s");
    expect(() => xhr.send()).not.toThrow();
  });

  it("keeps YouTube WebRTC untouched even with a previously enabled setting", () => {
    const page = openPage("https://www.youtube.com/watch?v=abc", true);
    expect(() => new page.RTCPeerConnection()).not.toThrow();
  });
});
