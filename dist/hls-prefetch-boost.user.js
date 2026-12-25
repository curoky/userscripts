// ==UserScript==
// @name         HLS Prefetch Boost
// @namespace    https://github.com/curoky/userscripts
// @version      0.1.0
// @description  Boost hls.js playback smoothness and fast-forward responsiveness with aggressive buffering and concurrent background fragment prefetching.
// @author       curoky
// @homepageURL  https://github.com/curoky/userscripts
// @supportURL   https://github.com/curoky/userscripts/issues
// @downloadURL  https://raw.githubusercontent.com/curoky/userscripts/master/dist/hls-prefetch-boost.user.js
// @updateURL    https://raw.githubusercontent.com/curoky/userscripts/master/dist/hls-prefetch-boost.user.js
// @match        *://*/*
// @grant        none
// @run-at       document-start
// ==/UserScript==
(function() {

//#region src/hls-prefetch-boost/prefetch-cache.ts
	const DEFAULT_MAX_CACHE_BYTES = 157286400;
	const DEFAULT_MAX_CONCURRENCY = 3;
	const DEFAULT_PREFETCH_AHEAD_SECONDS = 180;
	const DEFAULT_BACKOFF_BASE_MS = 1500;
	const MAX_BACKOFF_MS = 3e4;
	var FragmentPrefetchCache = class {
		maxCacheBytes;
		maxConcurrency;
		prefetchAheadSeconds;
		backoffBaseMs;
		fetchImpl;
		now;
		playlist = [];
		entries = /* @__PURE__ */ new Map();
		inflight = /* @__PURE__ */ new Map();
		consumedUrls = /* @__PURE__ */ new Set();
		cachedBytes = 0;
		currentTime = 0;
		backoffUntil = 0;
		consecutiveThrottleErrors = 0;
		backoffTimer = null;
		authBlocked = false;
		destroyed = false;
		constructor(options = {}) {
			this.maxCacheBytes = options.maxCacheBytes ?? DEFAULT_MAX_CACHE_BYTES;
			this.maxConcurrency = Math.max(1, options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY);
			this.prefetchAheadSeconds = options.prefetchAheadSeconds ?? DEFAULT_PREFETCH_AHEAD_SECONDS;
			this.backoffBaseMs = options.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS;
			this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
			this.now = options.now ?? (() => Date.now());
		}
		get totalCachedBytes() {
			return this.cachedBytes;
		}
		get cachedCount() {
			return this.entries.size;
		}
		get inflightCount() {
			return this.inflight.size;
		}
		updatePlaylist(fragments) {
			if (this.destroyed) return;
			const nextUrls = new Set(fragments.map((fragment) => fragment.url));
			this.playlist = fragments.filter((fragment) => Boolean(fragment.url)).slice().sort((a, b) => a.start - b.start);
			for (const url of this.consumedUrls) if (!nextUrls.has(url)) this.consumedUrls.delete(url);
			this.authBlocked = false;
			for (const [url, pending] of this.inflight) if (!nextUrls.has(url)) {
				pending.controller.abort();
				this.inflight.delete(url);
			}
			this.schedulePrefetch();
		}
		updatePlaybackTime(currentTime) {
			if (this.destroyed || !Number.isFinite(currentTime) || currentTime < 0) return;
			this.currentTime = currentTime;
			const windowEnd = currentTime + this.prefetchAheadSeconds;
			for (const [url, pending] of this.inflight) if (pending.end < currentTime || pending.start > windowEnd) {
				pending.controller.abort();
				this.inflight.delete(url);
			}
			this.evictIfNeeded();
			this.schedulePrefetch();
		}
		consume(url) {
			if (this.destroyed) return null;
			const cached = this.entries.get(url);
			if (cached) {
				this.entries.delete(url);
				this.consumedUrls.add(url);
				this.cachedBytes -= cached.byteLength;
				this.schedulePrefetch();
				return cached.data;
			}
			const pending = this.inflight.get(url);
			if (pending) {
				pending.consumed = true;
				this.consumedUrls.add(url);
				return pending.promise;
			}
			return null;
		}
		destroy() {
			this.destroyed = true;
			if (this.backoffTimer !== null) {
				clearTimeout(this.backoffTimer);
				this.backoffTimer = null;
			}
			for (const pending of this.inflight.values()) pending.controller.abort();
			this.inflight.clear();
			this.entries.clear();
			this.consumedUrls.clear();
			this.playlist = [];
			this.cachedBytes = 0;
		}
		schedulePrefetch() {
			if (this.destroyed || this.authBlocked || this.playlist.length === 0) return;
			const nowMs = this.now();
			if (nowMs < this.backoffUntil) {
				if (this.backoffTimer === null) {
					const delay = Math.max(0, this.backoffUntil - nowMs);
					this.backoffTimer = setTimeout(() => {
						this.backoffTimer = null;
						this.schedulePrefetch();
					}, delay);
				}
				return;
			}
			const windowEnd = this.currentTime + this.prefetchAheadSeconds;
			for (const fragment of this.playlist) {
				if (this.inflight.size >= this.maxConcurrency) break;
				if (fragment.start + fragment.duration < this.currentTime) continue;
				if (fragment.start > windowEnd) break;
				if (this.entries.has(fragment.url) || this.inflight.has(fragment.url) || this.consumedUrls.has(fragment.url)) continue;
				if (this.cachedBytes >= this.maxCacheBytes && !this.hasEvictablePastEntries()) break;
				this.startPrefetch(fragment);
			}
		}
		startPrefetch(fragment) {
			const controller = new AbortController();
			const fragmentEnd = fragment.start + fragment.duration;
			const inflightEntry = {
				promise: Promise.resolve(/* @__PURE__ */ new ArrayBuffer(0)),
				controller,
				start: fragment.start,
				end: fragmentEnd,
				consumed: false
			};
			const promise = (async () => {
				try {
					const response = await this.fetchImpl(fragment.url, {
						signal: controller.signal,
						credentials: "same-origin"
					});
					if (response.status === 401 || response.status === 403) {
						this.authBlocked = true;
						throw new Error(`HTTP ${response.status}`);
					}
					if (response.status === 429 || response.status === 503) {
						this.recordThrottleError();
						throw new Error(`HTTP ${response.status}`);
					}
					if (!response.ok) throw new Error(`HTTP ${response.status}`);
					const buffer = await response.arrayBuffer();
					this.consecutiveThrottleErrors = 0;
					if (!this.destroyed && !controller.signal.aborted && !inflightEntry.consumed) this.storeEntry(fragment, buffer);
					return buffer;
				} finally {
					if (this.inflight.get(fragment.url)?.controller === controller) this.inflight.delete(fragment.url);
					if (!this.destroyed) this.schedulePrefetch();
				}
			})();
			promise.catch(() => {});
			inflightEntry.promise = promise;
			this.inflight.set(fragment.url, inflightEntry);
		}
		storeEntry(fragment, data) {
			const byteLength = data.byteLength;
			if (byteLength > this.maxCacheBytes) return;
			const existing = this.entries.get(fragment.url);
			if (existing) this.cachedBytes -= existing.byteLength;
			this.entries.set(fragment.url, {
				data,
				byteLength,
				start: fragment.start,
				end: fragment.start + fragment.duration
			});
			this.cachedBytes += byteLength;
			this.evictIfNeeded();
		}
		hasEvictablePastEntries() {
			for (const entry of this.entries.values()) if (entry.end < this.currentTime) return true;
			return false;
		}
		evictIfNeeded() {
			if (this.cachedBytes <= this.maxCacheBytes) return;
			const pastEntries = [];
			const futureEntries = [];
			for (const pair of this.entries.entries()) if (pair[1].end < this.currentTime) pastEntries.push(pair);
			else futureEntries.push(pair);
			pastEntries.sort((a, b) => a[1].start - b[1].start);
			for (const [url, entry] of pastEntries) {
				if (this.cachedBytes <= this.maxCacheBytes) return;
				this.entries.delete(url);
				this.cachedBytes -= entry.byteLength;
			}
			futureEntries.sort((a, b) => b[1].start - a[1].start);
			for (const [url, entry] of futureEntries) {
				if (this.cachedBytes <= this.maxCacheBytes) return;
				this.entries.delete(url);
				this.cachedBytes -= entry.byteLength;
			}
		}
		recordThrottleError() {
			this.consecutiveThrottleErrors += 1;
			const delay = Math.min(MAX_BACKOFF_MS, this.backoffBaseMs * 2 ** (this.consecutiveThrottleErrors - 1));
			this.backoffUntil = this.now() + delay;
		}
	};

//#endregion
//#region src/hls-prefetch-boost/hls-prefetch-boost.ts
	const WRAPPED_HLS = Symbol("hls-prefetch-boost:wrapped");
	const DEFAULT_HLS_BUFFER_OVERRIDES = {
		maxBufferLength: 180,
		maxMaxBufferLength: 600,
		maxBufferSize: 12e7,
		backBufferLength: 30,
		startFragPrefetch: true,
		fragLoadingMaxRetry: 6,
		fragLoadingTimeOut: 2e4
	};
	function isPlainRecord(value) {
		return typeof value === "object" && value !== null && !Array.isArray(value);
	}
	function isHlsConstructor(value) {
		return typeof value === "function" && "Events" in value && isPlainRecord(value.Events);
	}
	function createStats(byteLength, startTime) {
		const endTime = performance.now();
		return {
			aborted: false,
			loaded: byteLength,
			total: byteLength,
			chunkCount: 1,
			bwEstimate: 0,
			loading: {
				start: startTime,
				first: endTime,
				end: endTime
			},
			parsing: {
				start: endTime,
				end: endTime
			},
			buffering: {
				start: endTime,
				first: endTime,
				end: endTime
			}
		};
	}
	function isEligibleFragmentContext(context) {
		if (!context || typeof context.url !== "string" || context.url.length === 0) return false;
		if (typeof context.rangeStart === "number" || typeof context.rangeEnd === "number") return false;
		if (context.responseType && context.responseType !== "arraybuffer") return false;
		return true;
	}
	function createPrefetchFragLoader(BaseLoader, cache) {
		return class PrefetchFragLoader {
			stats = createStats(0, performance.now());
			baseLoader;
			aborted = false;
			constructor(config) {
				this.baseLoader = new BaseLoader(config);
			}
			load(context, config, callbacks) {
				this.aborted = false;
				if (!isEligibleFragmentContext(context)) {
					this.baseLoader.load(context, config, callbacks);
					return;
				}
				const cachedOrPromise = cache.consume(context.url);
				if (cachedOrPromise === null) {
					this.baseLoader.load(context, config, callbacks);
					return;
				}
				const startTime = performance.now();
				const deliver = (data) => {
					if (this.aborted) return;
					const stats = createStats(data.byteLength, startTime);
					this.stats = stats;
					callbacks.onSuccess({
						url: context.url,
						data
					}, stats, context, null);
				};
				if (cachedOrPromise instanceof ArrayBuffer) {
					queueMicrotask(() => deliver(cachedOrPromise));
					return;
				}
				cachedOrPromise.then((data) => deliver(data), () => {
					if (!this.aborted) this.baseLoader.load(context, config, callbacks);
				});
			}
			abort() {
				this.aborted = true;
				this.baseLoader.abort();
			}
			destroy() {
				this.aborted = true;
				this.baseLoader.destroy();
			}
		};
	}
	function mergeHlsConfig(userConfig, HlsCtor, cache) {
		const base = isPlainRecord(userConfig) ? { ...userConfig } : {};
		const maxBufferLength = typeof base.maxBufferLength === "number" ? Math.max(base.maxBufferLength, DEFAULT_HLS_BUFFER_OVERRIDES.maxBufferLength) : DEFAULT_HLS_BUFFER_OVERRIDES.maxBufferLength;
		const maxMaxBufferLength = typeof base.maxMaxBufferLength === "number" ? Math.max(base.maxMaxBufferLength, DEFAULT_HLS_BUFFER_OVERRIDES.maxMaxBufferLength) : DEFAULT_HLS_BUFFER_OVERRIDES.maxMaxBufferLength;
		const maxBufferSize = typeof base.maxBufferSize === "number" ? Math.max(base.maxBufferSize, DEFAULT_HLS_BUFFER_OVERRIDES.maxBufferSize) : DEFAULT_HLS_BUFFER_OVERRIDES.maxBufferSize;
		const backBufferLength = typeof base.backBufferLength === "number" && base.backBufferLength >= 0 ? Math.min(base.backBufferLength, DEFAULT_HLS_BUFFER_OVERRIDES.backBufferLength) : DEFAULT_HLS_BUFFER_OVERRIDES.backBufferLength;
		const fragLoadingMaxRetry = typeof base.fragLoadingMaxRetry === "number" ? Math.max(base.fragLoadingMaxRetry, DEFAULT_HLS_BUFFER_OVERRIDES.fragLoadingMaxRetry) : DEFAULT_HLS_BUFFER_OVERRIDES.fragLoadingMaxRetry;
		const fragLoadingTimeOut = typeof base.fragLoadingTimeOut === "number" ? Math.max(base.fragLoadingTimeOut, DEFAULT_HLS_BUFFER_OVERRIDES.fragLoadingTimeOut) : DEFAULT_HLS_BUFFER_OVERRIDES.fragLoadingTimeOut;
		const nextConfig = {
			...base,
			maxBufferLength,
			maxMaxBufferLength,
			maxBufferSize,
			backBufferLength,
			startFragPrefetch: true,
			fragLoadingMaxRetry,
			fragLoadingTimeOut
		};
		const BaseLoader = base.fLoader ?? base.loader ?? HlsCtor.DefaultConfig?.fLoader ?? HlsCtor.DefaultConfig?.loader;
		if (typeof BaseLoader === "function") nextConfig.fLoader = createPrefetchFragLoader(BaseLoader, cache);
		return nextConfig;
	}
	function extractPrefetchFragments(data) {
		if (!isPlainRecord(data) || !isPlainRecord(data.details)) return [];
		if (data.details.live === true) return [];
		const rawFragments = data.details.fragments;
		if (!Array.isArray(rawFragments)) return [];
		const result = [];
		for (const item of rawFragments) {
			if (!item || typeof item.url !== "string" || item.url.length === 0) continue;
			if (Array.isArray(item.byteRange) && item.byteRange.length > 0 || typeof item.byteRangeStartOffset === "number" || typeof item.byteRangeEndOffset === "number") continue;
			if (typeof item.start !== "number" || typeof item.duration !== "number") continue;
			if (typeof item.sn !== "number") continue;
			result.push({
				url: item.url,
				start: item.start,
				duration: item.duration,
				sn: item.sn
			});
		}
		return result;
	}
	function attachPrefetchToHlsInstance(instance, HlsCtor, cache) {
		if (typeof instance.on !== "function" || !HlsCtor.Events) return;
		const events = HlsCtor.Events;
		let boundMedia = null;
		let lastTimeUpdateMs = 0;
		const syncMediaTime = () => {
			if (boundMedia) cache.updatePlaybackTime(boundMedia.currentTime);
		};
		const onTimeUpdate = () => {
			const now = Date.now();
			if (now - lastTimeUpdateMs < 500) return;
			lastTimeUpdateMs = now;
			syncMediaTime();
		};
		const detachMedia = () => {
			if (!boundMedia) return;
			boundMedia.removeEventListener("seeking", syncMediaTime);
			boundMedia.removeEventListener("seeked", syncMediaTime);
			boundMedia.removeEventListener("timeupdate", onTimeUpdate);
			boundMedia = null;
		};
		const attachMedia = (media) => {
			if (boundMedia === media) return;
			detachMedia();
			boundMedia = media;
			boundMedia.addEventListener("seeking", syncMediaTime);
			boundMedia.addEventListener("seeked", syncMediaTime);
			boundMedia.addEventListener("timeupdate", onTimeUpdate);
			syncMediaTime();
		};
		if (events.MEDIA_ATTACHED) instance.on(events.MEDIA_ATTACHED, (_event, data) => {
			if (isPlainRecord(data) && data.media instanceof HTMLMediaElement) attachMedia(data.media);
			else if (instance.media instanceof HTMLMediaElement) attachMedia(instance.media);
		});
		if (events.MEDIA_DETACHING) instance.on(events.MEDIA_DETACHING, () => {
			detachMedia();
		});
		if (events.LEVEL_LOADED) instance.on(events.LEVEL_LOADED, (_event, data) => {
			const fragments = extractPrefetchFragments(data);
			if (fragments.length > 0) cache.updatePlaylist(fragments);
		});
		if (events.DESTROYING) instance.on(events.DESTROYING, () => {
			detachMedia();
			cache.destroy();
		});
	}
	function wrapHlsConstructor(HlsCtor, cacheOptions) {
		if (HlsCtor[WRAPPED_HLS]) return HlsCtor;
		return new Proxy(HlsCtor, {
			construct(target, args, newTarget) {
				const cache = new FragmentPrefetchCache(cacheOptions);
				const nextArgs = [...args];
				nextArgs[0] = mergeHlsConfig(args[0], target, cache);
				const instance = Reflect.construct(target, nextArgs, newTarget);
				attachPrefetchToHlsInstance(instance, target, cache);
				return instance;
			},
			get(target, prop, receiver) {
				if (prop === WRAPPED_HLS) return true;
				return Reflect.get(target, prop, receiver);
			}
		});
	}
	function installHlsPrefetchBoost(targetWindow = window, cacheOptions) {
		const existing = targetWindow.Hls;
		if (isHlsConstructor(existing)) {
			targetWindow.Hls = wrapHlsConstructor(existing, cacheOptions);
			return;
		}
		let currentValue = existing;
		Object.defineProperty(targetWindow, "Hls", {
			configurable: true,
			enumerable: false,
			get() {
				return currentValue;
			},
			set(value) {
				currentValue = isHlsConstructor(value) ? wrapHlsConstructor(value, cacheOptions) : value;
			}
		});
	}

//#endregion
//#region src/hls-prefetch-boost/main.ts
	installHlsPrefetchBoost();

//#endregion
})();