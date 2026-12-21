export type Page = Window & typeof globalThis;
type UrlRule = (url: URL) => boolean;
type Mechanism = "WebRTC" | "fetch" | "XHR" | "WebSocket";

export interface GuardStatus {
  mechanisms: Mechanism[];
  total: number;
  hits: Map<string, number>;
  other: number;
}

export function normalizeHostname(host: string): string {
  return host.replace(/(?<!\.)\.$/, "");
}

function networkHost(
  page: Page,
  raw: string,
  rule: UrlRule,
): string | undefined {
  const url = page.URL.parse(raw, page.document.baseURI || page.location.href);
  if (!url || !["https:", "http:", "wss:", "ws:"].includes(url.protocol))
    return;
  url.hostname = normalizeHostname(url.hostname);
  return rule(url) ? url.hostname : undefined;
}

export function findIceHost(
  config: unknown,
  match: (host: string) => boolean,
): string | undefined {
  if (!config || typeof config !== "object" || !("iceServers" in config))
    return;
  if (!Array.isArray(config.iceServers)) return;
  for (const entry of config.iceServers) {
    if (!entry || typeof entry !== "object") continue;
    const urls: unknown = entry.urls;
    for (const url of Array.isArray(urls) ? urls : [urls]) {
      if (typeof url !== "string") continue;
      const host = /^(?:stun|turn)s?:([a-z0-9.-]+)(?=[:?]|$)/i
        .exec(url.trim())?.[1]
        ?.toLowerCase()
        .replace(/\.$/, "");
      if (host && match(host)) return host;
    }
  }
}

export function createGuard(page: Page, label: string) {
  const status: GuardStatus = {
    mechanisms: [],
    total: 0,
    hits: new Map(),
    other: 0,
  };
  function report(kind: Mechanism, host: string) {
    const key = `${kind} ${host}`;
    status.total++;
    const count = status.hits.get(key);
    if (count !== undefined) {
      status.hits.set(key, count + 1);
      return;
    }
    if (status.hits.size >= 20) {
      status.other++;
      return;
    }
    status.hits.set(key, 1);
    page.console.debug(`[Video PCDN Guard] ${label}: ${key}`);
  }

  function blockWebRTC(match: (config: unknown) => string | undefined) {
    function check(config: unknown) {
      const host = match(config);
      if (host) {
        report("WebRTC", host);
        throw new page.DOMException(
          "Video PCDN Guard blocked WebRTC",
          "NotAllowedError",
        );
      }
    }

    const browser = page as Page & {
      webkitRTCPeerConnection?: typeof RTCPeerConnection;
    };
    const constructors = new Map<
      typeof RTCPeerConnection,
      typeof RTCPeerConnection
    >();
    const prototypes = new Set<RTCPeerConnection>();
    for (const key of [
      "RTCPeerConnection",
      "webkitRTCPeerConnection",
    ] as const) {
      const native = browser[key];
      if (typeof native !== "function") continue;
      const prototype = native.prototype;
      // A page or another script can replace the browser constructor.
      if (typeof prototype?.setConfiguration !== "function") continue;
      let wrapped = constructors.get(native);
      if (!wrapped) {
        wrapped = new Proxy(native, {
          construct(target, args, newTarget) {
            check(args[0]);
            return Reflect.construct(target, args, newTarget);
          },
        });
        constructors.set(native, wrapped);
      }
      browser[key] = wrapped;
      if (!prototypes.has(prototype)) {
        prototypes.add(prototype);
        prototype.setConfiguration = new Proxy(prototype.setConfiguration, {
          apply(target, receiver, args) {
            check(args[0]);
            return Reflect.apply(target, receiver, args);
          },
        });
      }
    }
    if (constructors.size > 0) status.mechanisms.push("WebRTC");
  }

  function blockFetch(match: UrlRule) {
    const requestUrl = Object.getOwnPropertyDescriptor(
      page.Request.prototype,
      "url",
    )?.get;
    page.fetch = new Proxy(page.fetch, {
      apply(target, receiver, args) {
        if (!args.length) return Reflect.apply(target, receiver, args);
        const input: unknown = args[0];
        let raw: string | undefined;
        if (requestUrl && typeof input === "object" && input !== null) {
          try {
            // The native getter also recognizes Request objects from other windows.
            raw = Reflect.apply(requestUrl, input, []);
          } catch {
            // Non-Request input uses the same string conversion as fetch.
          }
        }
        if (raw === undefined) {
          try {
            raw = `${input}`;
            args[0] = raw;
          } catch (error) {
            return page.Promise.reject(error);
          }
        }
        const host = networkHost(page, raw, match);
        if (!host) return Reflect.apply(target, receiver, args);
        report("fetch", host);
        return page.Promise.reject(
          new page.TypeError("Video PCDN Guard blocked fetch"),
        );
      },
    });
    status.mechanisms.push("fetch");
  }

  function blockXhr(match: UrlRule) {
    const xhr = page.XMLHttpRequest.prototype;
    const blockedRequests = new WeakMap<XMLHttpRequest, string>();
    xhr.open = new Proxy(xhr.open, {
      apply(target, receiver, args) {
        if (args.length < 2) return Reflect.apply(target, receiver, args);
        args[0] = `${args[0]}`;
        const raw = `${args[1]}`;
        args[1] = raw;
        const result = Reflect.apply(target, receiver, args);
        const host = networkHost(page, raw, match);
        if (host) blockedRequests.set(receiver, host);
        else blockedRequests.delete(receiver);
        return result;
      },
    });
    xhr.send = new Proxy(xhr.send, {
      apply(target, receiver, args) {
        const host = blockedRequests.get(receiver);
        if (!host) return Reflect.apply(target, receiver, args);
        report("XHR", host);
        throw new page.DOMException(
          "Video PCDN Guard blocked XHR",
          "NetworkError",
        );
      },
    });
    status.mechanisms.push("XHR");
  }

  function blockWebSocket(match: UrlRule) {
    page.WebSocket = new Proxy(page.WebSocket, {
      construct(target, args, newTarget) {
        if (!args.length) return Reflect.construct(target, args, newTarget);
        const raw = `${args[0]}`;
        args[0] = raw;
        const host = networkHost(page, raw, match);
        if (!host) return Reflect.construct(target, args, newTarget);
        report("WebSocket", host);
        throw new page.DOMException(
          "Video PCDN Guard blocked WebSocket",
          "NetworkError",
        );
      },
    });
    status.mechanisms.push("WebSocket");
  }
  return { status, blockWebRTC, blockFetch, blockXhr, blockWebSocket };
}
