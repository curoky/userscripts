// ==UserScript==
// @name         Video PCDN Guard
// @namespace    https://github.com/curoky/userscripts
// @version      0.6.1
// @description  限制斗鱼、虎牙和哔哩哔哩经实测的视频 PCDN，展示本页状态。
// @author       curoky
// @homepageURL  https://github.com/curoky/userscripts
// @supportURL   https://github.com/curoky/userscripts/issues
// @downloadURL  https://raw.githubusercontent.com/curoky/userscripts/master/dist/video-pcdn-guard.user.js
// @updateURL    https://raw.githubusercontent.com/curoky/userscripts/master/dist/video-pcdn-guard.user.js
// @match        https://www.douyu.com/*
// @match        https://www.huya.com/*
// @match        https://www.bilibili.com/*
// @match        https://live.bilibili.com/*
// @match        https://www.youtube.com/*
// @run-at       document-start
// @inject-into  page
// @grant        unsafeWindow
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// ==/UserScript==
(function() {

//#region src/video-pcdn-guard/guard.ts
	function normalizeHostname(host) {
		return host.replace(/(?<!\.)\.$/, "");
	}
	function networkHost(page, raw, rule) {
		const url = page.URL.parse(raw, page.document.baseURI || page.location.href);
		if (!url || ![
			"https:",
			"http:",
			"wss:",
			"ws:"
		].includes(url.protocol)) return;
		url.hostname = normalizeHostname(url.hostname);
		return rule(url) ? url.hostname : void 0;
	}
	function findIceHost(config, match) {
		if (!config || typeof config !== "object" || !("iceServers" in config)) return;
		if (!Array.isArray(config.iceServers)) return;
		for (const entry of config.iceServers) {
			if (!entry || typeof entry !== "object") continue;
			const urls = entry.urls;
			for (const url of Array.isArray(urls) ? urls : [urls]) {
				if (typeof url !== "string") continue;
				const host = /^(?:stun|turn)s?:([a-z0-9.-]+)(?=[:?]|$)/i.exec(url.trim())?.[1]?.toLowerCase().replace(/\.$/, "");
				if (host && match(host)) return host;
			}
		}
	}
	function createGuard(page, label) {
		const status = {
			mechanisms: [],
			total: 0,
			hits: /* @__PURE__ */ new Map(),
			other: 0
		};
		function report(kind, host) {
			const key = `${kind} ${host}`;
			status.total++;
			const count = status.hits.get(key);
			if (count !== void 0) {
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
		function blockWebRTC(match) {
			function check(config) {
				const host = match(config);
				if (host) {
					report("WebRTC", host);
					throw new page.DOMException("Video PCDN Guard blocked WebRTC", "NotAllowedError");
				}
			}
			const browser = page;
			const constructors = /* @__PURE__ */ new Map();
			const prototypes = /* @__PURE__ */ new Set();
			for (const key of ["RTCPeerConnection", "webkitRTCPeerConnection"]) {
				const native = browser[key];
				if (typeof native !== "function") continue;
				const prototype = native.prototype;
				if (typeof prototype?.setConfiguration !== "function") continue;
				let wrapped = constructors.get(native);
				if (!wrapped) {
					wrapped = new Proxy(native, { construct(target, args, newTarget) {
						check(args[0]);
						return Reflect.construct(target, args, newTarget);
					} });
					constructors.set(native, wrapped);
				}
				browser[key] = wrapped;
				if (!prototypes.has(prototype)) {
					prototypes.add(prototype);
					prototype.setConfiguration = new Proxy(prototype.setConfiguration, { apply(target, receiver, args) {
						check(args[0]);
						return Reflect.apply(target, receiver, args);
					} });
				}
			}
			if (constructors.size > 0) status.mechanisms.push("WebRTC");
		}
		function blockFetch(match) {
			const requestUrl = Object.getOwnPropertyDescriptor(page.Request.prototype, "url")?.get;
			page.fetch = new Proxy(page.fetch, { apply(target, receiver, args) {
				if (!args.length) return Reflect.apply(target, receiver, args);
				const input = args[0];
				let raw;
				if (requestUrl && typeof input === "object" && input !== null) try {
					raw = Reflect.apply(requestUrl, input, []);
				} catch {}
				if (raw === void 0) try {
					raw = `${input}`;
					args[0] = raw;
				} catch (error) {
					return page.Promise.reject(error);
				}
				const host = networkHost(page, raw, match);
				if (!host) return Reflect.apply(target, receiver, args);
				report("fetch", host);
				return page.Promise.reject(new page.TypeError("Video PCDN Guard blocked fetch"));
			} });
			status.mechanisms.push("fetch");
		}
		function blockXhr(match) {
			const xhr = page.XMLHttpRequest.prototype;
			const blockedRequests = /* @__PURE__ */ new WeakMap();
			xhr.open = new Proxy(xhr.open, { apply(target, receiver, args) {
				if (args.length < 2) return Reflect.apply(target, receiver, args);
				args[0] = `${args[0]}`;
				const raw = `${args[1]}`;
				args[1] = raw;
				const result = Reflect.apply(target, receiver, args);
				const host = networkHost(page, raw, match);
				if (host) blockedRequests.set(receiver, host);
				else blockedRequests.delete(receiver);
				return result;
			} });
			xhr.send = new Proxy(xhr.send, { apply(target, receiver, args) {
				const host = blockedRequests.get(receiver);
				if (!host) return Reflect.apply(target, receiver, args);
				report("XHR", host);
				throw new page.DOMException("Video PCDN Guard blocked XHR", "NetworkError");
			} });
			status.mechanisms.push("XHR");
		}
		function blockWebSocket(match) {
			page.WebSocket = new Proxy(page.WebSocket, { construct(target, args, newTarget) {
				if (!args.length) return Reflect.construct(target, args, newTarget);
				const raw = `${args[0]}`;
				args[0] = raw;
				const host = networkHost(page, raw, match);
				if (!host) return Reflect.construct(target, args, newTarget);
				report("WebSocket", host);
				throw new page.DOMException("Video PCDN Guard blocked WebSocket", "NetworkError");
			} });
			status.mechanisms.push("WebSocket");
		}
		return {
			status,
			blockWebRTC,
			blockFetch,
			blockXhr,
			blockWebSocket
		};
	}

//#endregion
//#region src/video-pcdn-guard/huya-monitor.ts
	function videoSlice(path) {
		return path.startsWith("/huyalive/") && !path.startsWith("/huyalive/chat-") && path.endsWith(".slice");
	}
	function within(host, domain) {
		host = normalizeHostname(host);
		return host === domain || host.endsWith(`.${domain}`);
	}
	function isHuyaP2pSlice(url) {
		return within(url.hostname, "p2p.huya.com") && videoSlice(url.pathname);
	}
	function huyaSliceSignal(url) {
		if (url.protocol !== "http:" && url.protocol !== "https:") return;
		if (isHuyaP2pSlice(url)) return "known";
		if (videoSlice(url.pathname)) return "uncovered";
		if (!within(url.hostname, "bytefcdnrd.com")) return;
		const separator = url.pathname.indexOf("/", 1);
		if (separator > 0 && within(url.pathname.slice(1, separator), "p2p.huya.com") && videoSlice(url.pathname.slice(separator))) return "uncovered";
	}
	function monitorHuyaSlices(page) {
		if (!page.PerformanceObserver?.supportedEntryTypes.includes("resource")) return;
		let known = 0;
		let uncovered = 0;
		const hosts = /* @__PURE__ */ new Set();
		new page.PerformanceObserver((list) => {
			for (const entry of list.getEntries()) {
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
		}).observe({
			type: "resource",
			buffered: true
		});
		return () => {
			if (!known && !uncovered) return "未观察到虎牙视频切片特征";
			const signals = [];
			if (uncovered) signals.push(`疑似未覆盖的视频切片：${uncovered} 条（${[...hosts].join("、")}）`);
			if (known) signals.push(`已知 P2P 域的视频切片记录：${known} 条`);
			return signals.join("；");
		};
	}

//#endregion
//#region src/video-pcdn-guard/rtc-diagnostics.ts
	function connectionType(peer) {
		try {
			const pair = peer.sctp?.transport.iceTransport.getSelectedCandidatePair?.();
			if (pair?.local.type && pair.remote.type) return pair.local.type === "relay" || pair.remote.type === "relay" ? "TURN 中继" : "直连";
		} catch {}
		return "路径未知";
	}
	function monitorRtcUploads(page) {
		if (typeof page.RTCPeerConnection?.prototype?.getStats !== "function") return () => "当前页面无法读取 WebRTC 统计";
		const peers = /* @__PURE__ */ new Map();
		const paths = /* @__PURE__ */ new Set();
		let timer;
		let polling = false;
		let observed = 0;
		let skipped = 0;
		let failures = 0;
		let total = 0;
		let lastDelta = 0;
		let firstSend;
		let lastSend = 0;
		async function poll() {
			if (polling) return;
			polling = true;
			try {
				lastDelta = (await Promise.all(Array.from(peers, async ([peer, previous]) => {
					try {
						const stats = await peer.getStats();
						let delta = 0;
						stats.forEach((entry) => {
							if (entry.type !== "data-channel") return;
							const bytes = entry.bytesSent;
							if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0) return;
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
				}))).reduce((sum, bytes) => sum + bytes, 0);
				total += lastDelta;
				if (lastDelta) {
					lastSend = page.performance.now();
					firstSend ??= lastSend;
				}
				if (!peers.size) {
					page.clearInterval(timer);
					timer = void 0;
				}
			} finally {
				polling = false;
			}
		}
		const browser = page;
		const wrappers = /* @__PURE__ */ new Map();
		for (const key of ["RTCPeerConnection", "webkitRTCPeerConnection"]) {
			const ctor = browser[key];
			if (typeof ctor !== "function") continue;
			let wrapped = wrappers.get(ctor);
			if (!wrapped) {
				wrapped = new Proxy(ctor, { construct(target, args, newTarget) {
					const peer = Reflect.construct(target, args, newTarget);
					if (peers.size >= 32) skipped++;
					else {
						observed++;
						peers.set(peer, /* @__PURE__ */ new Map());
						timer ??= page.setInterval(() => void poll(), 2e3);
					}
					return peer;
				} });
				wrappers.set(ctor, wrapped);
			}
			browser[key] = wrapped;
		}
		return () => {
			if (!observed) return "已开启，尚未观察到可采样的连接";
			const result = [
				`已观察 ${observed} 条连接`,
				`DataChannel 累计发送 ${total.toLocaleString()} B`,
				`最近一轮新增 ${lastDelta.toLocaleString()} B`
			];
			if (firstSend !== void 0) {
				const span = Math.round((lastSend - firstSend) / 1e3);
				result.push(span ? `首末有增量的采样相隔约 ${span} 秒` : "目前仅一轮采样发现上传", `发送路径：${[...paths].join("、")}`);
			}
			if (skipped) result.push(`${skipped} 条连接超过采样上限`);
			if (failures) result.push(`${failures} 次统计读取失败`);
			return result.join("；");
		};
	}

//#endregion
//#region src/video-pcdn-guard/status.ts
	function createStatusMenu(page, label, status, { inactiveMessage = "已停用", observe, rtc } = {}) {
		const { document } = page;
		let current;
		return () => {
			if (current?.open && current.isConnected) {
				current.focus();
				return;
			}
			const host = document.createElement("div");
			host.setAttribute("data-video-pcdn-guard-status", "");
			const shadow = host.attachShadow({ mode: "open" });
			const style = document.createElement("style");
			style.textContent = `
      dialog {
        box-sizing: border-box;
        width: min(32rem, calc(100vw - 2rem));
        max-height: calc(100dvh - 2rem);
        padding: 1.25rem;
        border: 1px solid GrayText;
        border-radius: .75rem;
        color-scheme: light dark;
        background: Canvas;
        color: CanvasText;
        font: 1rem/1.55 system-ui, sans-serif;
      }
      dialog::backdrop { background: rgb(0 0 0 / 45%); }
      h2 { margin: 0 0 .75rem; font-size: 1.2rem; }
      p { margin: .4rem 0; }
      pre { margin: .5rem 0; font: .875rem/1.55 ui-monospace, monospace;
        white-space: pre-wrap; overflow-wrap: anywhere; }
      small { display: block; margin: .75rem 0; }
      form { text-align: end; }
      button { font: inherit; padding: .25rem .85rem; }
    `;
			const dialog = document.createElement("dialog");
			dialog.setAttribute("aria-labelledby", "title");
			const title = document.createElement("h2");
			title.id = "title";
			title.textContent = `Video PCDN Guard · ${label}`;
			const protection = document.createElement("p");
			protection.textContent = `平台保护：${status ? "已开启" : inactiveMessage}`;
			const mechanisms = document.createElement("p");
			mechanisms.textContent = `已安装的拦截规则：${status?.mechanisms.join("、") || "无"}`;
			const count = document.createElement("p");
			const details = document.createElement("pre");
			const observation = document.createElement("p");
			const observationNote = document.createElement("small");
			observationNote.textContent = observe ? "来自浏览器的 HTTP 资源记录，仅供排查；未观察到不代表没有 PCDN。仅列前 5 个疑似域名。" : "";
			observationNote.hidden = !observe;
			const upload = document.createElement("p");
			const uploadNote = document.createElement("small");
			uploadNote.hidden = !rtc;
			uploadNote.textContent = "只统计采样到的 WebRTC DataChannel 发送字节，不包含 HTTP 或音视频轨道，也不能确认发送的是视频分片。";
			const scope = document.createElement("small");
			scope.textContent = "仅统计当前标签页的主文档，不含嵌入框架或 Worker；刷新后重新计数，站内无刷新跳转会保留累计值。";
			const form = document.createElement("form");
			form.method = "dialog";
			const close = document.createElement("button");
			close.textContent = "关闭";
			close.autofocus = true;
			form.append(close);
			dialog.append(title, protection, mechanisms, count, details, observation, observationNote, upload, uploadNote, scope, form);
			shadow.append(style, dialog);
			document.documentElement.append(host);
			let lastTotal;
			function render() {
				const summary = `PCDN 监测：${observe?.() ?? "本站暂无监测项"}`;
				if (observation.textContent !== summary) observation.textContent = summary;
				const uploadSummary = `WebRTC 上传诊断：${rtc?.() ?? "已关闭"}`;
				if (upload.textContent !== uploadSummary) upload.textContent = uploadSummary;
				const total = status?.total ?? 0;
				if (total === lastTotal) return;
				lastTotal = total;
				count.textContent = total === 0 && status ? "累计拦截：0 次，尚未命中规则" : `累计拦截：${total} 次`;
				const lines = Array.from(status?.hits ?? [], ([key, times]) => `${key} × ${times}`);
				if (status?.other) lines.push(`其他命中 × ${status.other}`);
				details.textContent = lines.join("\n");
				details.hidden = lines.length === 0;
			}
			render();
			dialog.showModal();
			current = dialog;
			const timer = page.setInterval(() => {
				if (dialog.open && dialog.isConnected) render();
				else page.clearInterval(timer);
			}, 500);
			dialog.addEventListener("close", () => {
				page.clearInterval(timer);
				host.remove();
				if (current === dialog) current = void 0;
			}, { once: true });
		};
	}

//#endregion
//#region src/video-pcdn-guard/sites.ts
	function registerStatusMenu(page, label, status, options = {}) {
		if (page.top !== page) return;
		const key = `rtc-diagnostics:${page.location.hostname}`;
		const enabled = GM_getValue(key, false) === true;
		GM_registerMenuCommand("Video PCDN Guard：查看本页状态", createStatusMenu(page, label, status, {
			...options,
			rtc: enabled ? monitorRtcUploads(page) : void 0
		}));
		GM_registerMenuCommand(`${enabled ? "关闭" : "开启"} WebRTC 上传诊断并刷新`, () => {
			GM_setValue(key, !enabled);
			page.location.reload();
		});
	}
	function setupSite(page, id, label) {
		const key = `enabled:${id}`;
		const enabled = GM_getValue(key, true) === true;
		const guard = enabled ? createGuard(page, label) : void 0;
		function registerMenus(observe) {
			if (page.top !== page) return;
			registerStatusMenu(page, label, guard?.status, { observe });
			GM_registerMenuCommand(`${label}：${enabled ? "停用" : "启用"}PCDN 保护并刷新`, () => {
				GM_setValue(key, !enabled);
				page.location.reload();
			});
		}
		return {
			guard,
			registerMenus
		};
	}
	function protectDouyu(page) {
		const { guard, registerMenus } = setupSite(page, "douyu", "斗鱼");
		guard?.blockXhr(({ hostname, pathname }) => hostname === "sdkapi.douyucdn.cn" && pathname === "/p2p");
		registerMenus();
	}
	function protectHuya(page) {
		const { guard, registerMenus } = setupSite(page, "huya", "虎牙");
		if (guard) {
			const peer = /^\d+(?:-v6)?-server\.va\.huya\.com$/;
			guard.blockWebRTC((config) => findIceHost(config, (host) => peer.test(host)));
			guard.blockFetch(isHuyaP2pSlice);
		}
		registerMenus(page.top === page ? monitorHuyaSlices(page) ?? (() => "浏览器不支持资源记录监测") : void 0);
	}
	function protectBilibili(page) {
		const { guard, registerMenus } = setupSite(page, "bilibili", "哔哩哔哩");
		if (guard && page.location.hostname === "live.bilibili.com") {
			guard.blockWebRTC((config) => findIceHost(config, (host) => /^stun6?(?:-\d+)?\.chat\.bilibili\.com$/.test(host)));
			guard.blockXhr(({ hostname, pathname }) => hostname === "api.live.bilibili.com" && pathname === "/xlive/open-interface/v2/tracker/conf");
			guard.blockWebSocket(({ hostname }) => hostname === "tracker.chat.bilibili.com" || /^[a-z0-9-]+-ccc-live-tracker-\d+\.chat\.bilibili\.com$/.test(hostname));
		} else if (guard) {
			guard.blockFetch(({ hostname, pathname }) => hostname === "api.bilibili.com" && pathname === "/x/pd-proxy/tracker");
			guard.blockWebSocket(({ hostname, pathname }) => hostname === "hw-edge-v2.solseed.cn" && pathname === "/webrtc");
		}
		registerMenus();
	}
	function protectCurrentSite(page) {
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
			case "www.youtube.com": registerStatusMenu(page, "YouTube", void 0, { inactiveMessage: "尚无已实测的 PCDN 规则" });
		}
	}

//#endregion
//#region src/video-pcdn-guard/main.ts
	protectCurrentSite(unsafeWindow);

//#endregion
})();