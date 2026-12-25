export interface PrefetchFragment {
  url: string;
  start: number;
  duration: number;
  sn: number;
}

export interface PrefetchCacheOptions {
  maxCacheBytes?: number;
  maxConcurrency?: number;
  prefetchAheadSeconds?: number;
  backoffBaseMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

interface CacheEntry {
  data: ArrayBuffer;
  byteLength: number;
  start: number;
  end: number;
}

interface InflightEntry {
  promise: Promise<ArrayBuffer>;
  controller: AbortController;
  start: number;
  end: number;
  consumed: boolean;
}

const DEFAULT_MAX_CACHE_BYTES = 150 * 1024 * 1024;
const DEFAULT_MAX_CONCURRENCY = 3;
const DEFAULT_PREFETCH_AHEAD_SECONDS = 180;
const DEFAULT_BACKOFF_BASE_MS = 1500;
const MAX_BACKOFF_MS = 30_000;

export class FragmentPrefetchCache {
  readonly maxCacheBytes: number;
  readonly maxConcurrency: number;
  readonly prefetchAheadSeconds: number;

  private readonly backoffBaseMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  private playlist: PrefetchFragment[] = [];
  private entries = new Map<string, CacheEntry>();
  private inflight = new Map<string, InflightEntry>();
  private consumedUrls = new Set<string>();
  private cachedBytes = 0;
  private currentTime = 0;
  private backoffUntil = 0;
  private consecutiveThrottleErrors = 0;
  private backoffTimer: ReturnType<typeof setTimeout> | null = null;
  private authBlocked = false;
  private destroyed = false;

  constructor(options: PrefetchCacheOptions = {}) {
    this.maxCacheBytes = options.maxCacheBytes ?? DEFAULT_MAX_CACHE_BYTES;
    this.maxConcurrency = Math.max(
      1,
      options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY,
    );
    this.prefetchAheadSeconds =
      options.prefetchAheadSeconds ?? DEFAULT_PREFETCH_AHEAD_SECONDS;
    this.backoffBaseMs = options.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.now = options.now ?? (() => Date.now());
  }

  get totalCachedBytes(): number {
    return this.cachedBytes;
  }

  get cachedCount(): number {
    return this.entries.size;
  }

  get inflightCount(): number {
    return this.inflight.size;
  }

  updatePlaylist(fragments: PrefetchFragment[]): void {
    if (this.destroyed) {
      return;
    }

    const nextUrls = new Set(fragments.map((fragment) => fragment.url));
    this.playlist = fragments
      .filter((fragment) => Boolean(fragment.url))
      .slice()
      .sort((a, b) => a.start - b.start);

    // Prune consumed URLs that no longer belong to the active playlist (e.g. quality switch).
    for (const url of this.consumedUrls) {
      if (!nextUrls.has(url)) {
        this.consumedUrls.delete(url);
      }
    }

    // Reset auth block when switching to a new playlist.
    this.authBlocked = false;

    // Abort in-flight requests that no longer belong to the active playlist (e.g. quality switch).
    for (const [url, pending] of this.inflight) {
      if (!nextUrls.has(url)) {
        pending.controller.abort();
        this.inflight.delete(url);
      }
    }

    this.schedulePrefetch();
  }

  updatePlaybackTime(currentTime: number): void {
    if (this.destroyed || !Number.isFinite(currentTime) || currentTime < 0) {
      return;
    }

    this.currentTime = currentTime;
    const windowEnd = currentTime + this.prefetchAheadSeconds;

    // Keep in-flight requests that fall inside the new forward window; abort stale ones.
    for (const [url, pending] of this.inflight) {
      const outsideWindow =
        pending.end < currentTime || pending.start > windowEnd;
      if (outsideWindow) {
        pending.controller.abort();
        this.inflight.delete(url);
      }
    }

    this.evictIfNeeded();
    this.schedulePrefetch();
  }

  consume(url: string): ArrayBuffer | Promise<ArrayBuffer> | null {
    if (this.destroyed) {
      return null;
    }

    const cached = this.entries.get(url);
    if (cached) {
      this.entries.delete(url);
      this.consumedUrls.add(url);
      this.cachedBytes -= cached.byteLength;
      // Freeing space allows prefetching further ahead.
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

  destroy(): void {
    this.destroyed = true;
    if (this.backoffTimer !== null) {
      clearTimeout(this.backoffTimer);
      this.backoffTimer = null;
    }

    for (const pending of this.inflight.values()) {
      pending.controller.abort();
    }
    this.inflight.clear();
    this.entries.clear();
    this.consumedUrls.clear();
    this.playlist = [];
    this.cachedBytes = 0;
  }

  private schedulePrefetch(): void {
    if (this.destroyed || this.authBlocked || this.playlist.length === 0) {
      return;
    }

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
      if (this.inflight.size >= this.maxConcurrency) {
        break;
      }

      const fragmentEnd = fragment.start + fragment.duration;
      if (fragmentEnd < this.currentTime) {
        continue;
      }
      if (fragment.start > windowEnd) {
        break;
      }
      if (
        this.entries.has(fragment.url) ||
        this.inflight.has(fragment.url) ||
        this.consumedUrls.has(fragment.url)
      ) {
        continue;
      }

      // Stop scheduling if cache is already full of forward fragments.
      if (
        this.cachedBytes >= this.maxCacheBytes &&
        !this.hasEvictablePastEntries()
      ) {
        break;
      }

      this.startPrefetch(fragment);
    }
  }

  private startPrefetch(fragment: PrefetchFragment): void {
    const controller = new AbortController();
    const fragmentEnd = fragment.start + fragment.duration;
    const inflightEntry: InflightEntry = {
      promise: Promise.resolve(new ArrayBuffer(0)),
      controller,
      start: fragment.start,
      end: fragmentEnd,
      consumed: false,
    };

    const promise = (async () => {
      try {
        const response = await this.fetchImpl(fragment.url, {
          signal: controller.signal,
          credentials: "same-origin",
        });

        if (response.status === 401 || response.status === 403) {
          this.authBlocked = true;
          throw new Error(`HTTP ${response.status}`);
        }

        if (response.status === 429 || response.status === 503) {
          this.recordThrottleError();
          throw new Error(`HTTP ${response.status}`);
        }

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const buffer = await response.arrayBuffer();
        this.consecutiveThrottleErrors = 0;

        if (
          !this.destroyed &&
          !controller.signal.aborted &&
          !inflightEntry.consumed
        ) {
          this.storeEntry(fragment, buffer);
        }

        return buffer;
      } finally {
        const current = this.inflight.get(fragment.url);
        if (current?.controller === controller) {
          this.inflight.delete(fragment.url);
        }
        if (!this.destroyed) {
          this.schedulePrefetch();
        }
      }
    })();

    // Prevent unhandled rejection warnings when nobody consumes a failed background prefetch.
    promise.catch(() => {});

    inflightEntry.promise = promise;
    this.inflight.set(fragment.url, inflightEntry);
  }

  private storeEntry(fragment: PrefetchFragment, data: ArrayBuffer): void {
    const byteLength = data.byteLength;
    if (byteLength > this.maxCacheBytes) {
      return;
    }

    const existing = this.entries.get(fragment.url);
    if (existing) {
      this.cachedBytes -= existing.byteLength;
    }

    this.entries.set(fragment.url, {
      data,
      byteLength,
      start: fragment.start,
      end: fragment.start + fragment.duration,
    });
    this.cachedBytes += byteLength;
    this.evictIfNeeded();
  }

  private hasEvictablePastEntries(): boolean {
    for (const entry of this.entries.values()) {
      if (entry.end < this.currentTime) {
        return true;
      }
    }
    return false;
  }

  private evictIfNeeded(): void {
    if (this.cachedBytes <= this.maxCacheBytes) {
      return;
    }

    // First evict fragments behind the current playback position (oldest first).
    const pastEntries: Array<[string, CacheEntry]> = [];
    const futureEntries: Array<[string, CacheEntry]> = [];

    for (const pair of this.entries.entries()) {
      if (pair[1].end < this.currentTime) {
        pastEntries.push(pair);
      } else {
        futureEntries.push(pair);
      }
    }

    pastEntries.sort((a, b) => a[1].start - b[1].start);
    for (const [url, entry] of pastEntries) {
      if (this.cachedBytes <= this.maxCacheBytes) {
        return;
      }
      this.entries.delete(url);
      this.cachedBytes -= entry.byteLength;
    }

    // If still over budget, evict the furthest-ahead fragments first so nearby seek targets stay hot.
    futureEntries.sort((a, b) => b[1].start - a[1].start);
    for (const [url, entry] of futureEntries) {
      if (this.cachedBytes <= this.maxCacheBytes) {
        return;
      }
      this.entries.delete(url);
      this.cachedBytes -= entry.byteLength;
    }
  }

  private recordThrottleError(): void {
    this.consecutiveThrottleErrors += 1;
    const delay = Math.min(
      MAX_BACKOFF_MS,
      this.backoffBaseMs * 2 ** (this.consecutiveThrottleErrors - 1),
    );
    this.backoffUntil = this.now() + delay;
  }
}
