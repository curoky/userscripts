import { describe, expect, it, vi } from "vitest";
import {
  createPrefetchFragLoader,
  DEFAULT_HLS_BUFFER_OVERRIDES,
  extractPrefetchFragments,
  type HlsConfig,
  type HlsConstructorLike,
  type HlsLoader,
  type HlsLoaderCallbacks,
  type HlsLoaderContext,
  installHlsPrefetchBoost,
  mergeHlsConfig,
  type WindowWithHls,
} from "./hls-prefetch-boost.js";
import {
  FragmentPrefetchCache,
  type PrefetchFragment,
} from "./prefetch-cache.js";

function makeFragments(count: number, duration = 10): PrefetchFragment[] {
  return Array.from({ length: count }, (_, index) => ({
    url: `https://cdn.example.com/seg-${index}.ts`,
    start: index * duration,
    duration,
    sn: index,
  }));
}

function makeBuffer(byteLength: number, fill = 1): ArrayBuffer {
  const view = new Uint8Array(byteLength);
  view.fill(fill);
  return view.buffer;
}

describe("FragmentPrefetchCache", () => {
  it("prefetches up to maxConcurrency fragments and allows consuming them", async () => {
    const requestedUrls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      return new Response(makeBuffer(1024), { status: 200 });
    }) as unknown as typeof fetch;

    const cache = new FragmentPrefetchCache({
      maxCacheBytes: 10 * 1024,
      maxConcurrency: 2,
      prefetchAheadSeconds: 30,
      fetchImpl,
    });

    cache.updatePlaylist(makeFragments(5, 10));

    // Wait for microtasks / async fetches to settle.
    await vi.waitFor(() => {
      expect(cache.cachedCount).toBe(4);
    });

    expect(requestedUrls).toEqual([
      "https://cdn.example.com/seg-0.ts",
      "https://cdn.example.com/seg-1.ts",
      "https://cdn.example.com/seg-2.ts",
      "https://cdn.example.com/seg-3.ts",
    ]);
    expect(cache.totalCachedBytes).toBe(4096);

    const consumed = cache.consume("https://cdn.example.com/seg-0.ts");
    expect(consumed).toBeInstanceOf(ArrayBuffer);
    expect((consumed as ArrayBuffer).byteLength).toBe(1024);
    expect(cache.cachedCount).toBe(3);

    // Consumed fragments must not be immediately re-prefetched while still in window.
    await Promise.resolve();
    expect(requestedUrls).toHaveLength(4);

    cache.destroy();
  });

  it("re-prioritizes on fast-forward seek, aborts stale inflight, and reuses in-window inflight", async () => {
    const resolvers = new Map<string, (response: Response) => void>();
    const abortedUrls: string[] = [];

    const fetchImpl = vi.fn(
      (input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const url = String(input);
          resolvers.set(url, resolve);
          init?.signal?.addEventListener("abort", () => {
            abortedUrls.push(url);
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    ) as unknown as typeof fetch;

    const cache = new FragmentPrefetchCache({
      maxCacheBytes: 10 * 1024,
      maxConcurrency: 2,
      prefetchAheadSeconds: 20,
      fetchImpl,
    });

    cache.updatePlaylist(makeFragments(10, 10));
    expect(cache.inflightCount).toBe(2);

    // Seek forward to t=15: seg-0 (0..10) is behind playback -> aborted; seg-1 (10..20) stays in-flight.
    cache.updatePlaybackTime(15);
    expect(abortedUrls).toEqual(["https://cdn.example.com/seg-0.ts"]);

    // Consuming seg-1 should return the in-flight promise.
    const inflightPromise = cache.consume("https://cdn.example.com/seg-1.ts");
    expect(inflightPromise).toBeInstanceOf(Promise);

    resolvers.get("https://cdn.example.com/seg-1.ts")?.(
      new Response(makeBuffer(512, 7), { status: 200 }),
    );
    const data = await (inflightPromise as Promise<ArrayBuffer>);
    expect(data.byteLength).toBe(512);
    // Inflight fragment consumed directly by hls.js must not be duplicated into cache.
    expect(cache.consume("https://cdn.example.com/seg-1.ts")).toBeNull();

    cache.destroy();
  });

  it("evicts past fragments before future fragments when exceeding maxCacheBytes", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(makeBuffer(1000), { status: 200 });
    }) as unknown as typeof fetch;

    const cache = new FragmentPrefetchCache({
      maxCacheBytes: 2000,
      maxConcurrency: 2,
      prefetchAheadSeconds: 50,
      fetchImpl,
    });

    cache.updatePlaylist(makeFragments(5, 10));
    await vi.waitFor(() => {
      expect(cache.totalCachedBytes).toBe(2000);
    });

    // Advance playback past seg-0 and seg-1 so they become evictable past entries.
    cache.updatePlaybackTime(25);
    await vi.waitFor(() => {
      expect(cache.consume("https://cdn.example.com/seg-2.ts")).not.toBeNull();
    });

    cache.destroy();
  });

  it("backs off on HTTP 429 responses", async () => {
    let nowMs = 1000;
    const fetchImpl = vi.fn(async () => {
      return new Response(null, { status: 429 });
    }) as unknown as typeof fetch;

    const cache = new FragmentPrefetchCache({
      maxCacheBytes: 10 * 1024,
      maxConcurrency: 1,
      prefetchAheadSeconds: 30,
      backoffBaseMs: 2000,
      fetchImpl,
      now: () => nowMs,
    });

    cache.updatePlaylist(makeFragments(3, 10));
    await vi.waitFor(() => {
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    // While inside backoff window, updatePlaybackTime should not trigger another fetch.
    nowMs = 1500;
    cache.updatePlaybackTime(5);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    cache.destroy();
  });

  it("stops background prefetching for the playlist on HTTP 401/403", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(null, { status: 403 });
    }) as unknown as typeof fetch;

    const cache = new FragmentPrefetchCache({
      maxCacheBytes: 10 * 1024,
      maxConcurrency: 1,
      prefetchAheadSeconds: 30,
      fetchImpl,
    });

    cache.updatePlaylist(makeFragments(3, 10));
    await vi.waitFor(() => {
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    // Subsequent playback updates should not trigger more 403 requests.
    cache.updatePlaybackTime(10);
    await Promise.resolve();
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    cache.destroy();
  });
});

describe("hls-prefetch-boost integration", () => {
  it("merges aggressive buffer defaults while respecting larger site values", () => {
    const cache = new FragmentPrefetchCache();
    const DummyLoader = class implements HlsLoader {
      load(): void {}
      abort(): void {}
      destroy(): void {}
    };
    const FakeHls = class {} as unknown as HlsConstructorLike;
    FakeHls.DefaultConfig = { loader: DummyLoader };

    const merged = mergeHlsConfig(
      { maxBufferLength: 40, liveSyncDurationCount: 4 },
      FakeHls,
      cache,
    );

    expect(merged.liveSyncDurationCount).toBe(4);
    expect(merged.maxBufferLength).toBe(
      DEFAULT_HLS_BUFFER_OVERRIDES.maxBufferLength,
    );
    expect(merged.maxBufferSize).toBe(
      DEFAULT_HLS_BUFFER_OVERRIDES.maxBufferSize,
    );
    expect(merged.backBufferLength).toBe(
      DEFAULT_HLS_BUFFER_OVERRIDES.backBufferLength,
    );
    expect(merged.startFragPrefetch).toBe(true);
    expect(typeof merged.fLoader).toBe("function");

    const larger = mergeHlsConfig({ maxBufferLength: 300 }, FakeHls, cache);
    expect(larger.maxBufferLength).toBe(300);

    cache.destroy();
  });

  it("serves cached fragments via fLoader and falls back to BaseLoader on miss", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(makeBuffer(256, 3), { status: 200 });
    }) as unknown as typeof fetch;

    const cache = new FragmentPrefetchCache({
      maxCacheBytes: 10 * 1024,
      maxConcurrency: 1,
      prefetchAheadSeconds: 20,
      fetchImpl,
    });
    cache.updatePlaylist(makeFragments(2, 10));

    await vi.waitFor(() => {
      expect(cache.cachedCount).toBe(2);
    });

    const baseLoad = vi.fn();
    class BaseLoader implements HlsLoader {
      load = baseLoad;
      abort = vi.fn();
      destroy = vi.fn();
    }

    const PrefetchLoader = createPrefetchFragLoader(BaseLoader, cache);
    const loader = new PrefetchLoader({});

    const onSuccess = vi.fn();
    const callbacks: HlsLoaderCallbacks = {
      onSuccess,
      onError: vi.fn(),
      onTimeout: vi.fn(),
    };

    const hitContext: HlsLoaderContext = {
      url: "https://cdn.example.com/seg-0.ts",
      responseType: "arraybuffer",
    };
    loader.load(hitContext, {}, callbacks);

    await vi.waitFor(() => {
      expect(onSuccess).toHaveBeenCalledTimes(1);
    });
    expect(baseLoad).not.toHaveBeenCalled();

    // Byte-range requests bypass prefetch cache and go straight to BaseLoader.
    const rangeContext: HlsLoaderContext = {
      url: "https://cdn.example.com/seg-1.ts",
      responseType: "arraybuffer",
      rangeStart: 0,
      rangeEnd: 100,
    };
    loader.load(rangeContext, {}, callbacks);
    expect(baseLoad).toHaveBeenCalledTimes(1);

    cache.destroy();
  });

  it("extracts only non-byterange numeric fragments from LEVEL_LOADED payload", () => {
    const fragments = extractPrefetchFragments({
      details: {
        fragments: [
          { url: "https://cdn.example.com/0.ts", start: 0, duration: 6, sn: 0 },
          {
            url: "https://cdn.example.com/init.mp4",
            start: 0,
            duration: 0,
            sn: "initSegment",
          },
          {
            url: "https://cdn.example.com/1.ts",
            start: 6,
            duration: 6,
            sn: 1,
            byteRange: [0, 100],
          },
        ],
      },
    });

    expect(fragments).toEqual([
      { url: "https://cdn.example.com/0.ts", start: 0, duration: 6, sn: 0 },
    ]);

    // Live playlists should be skipped.
    expect(
      extractPrefetchFragments({
        details: {
          live: true,
          fragments: [
            {
              url: "https://cdn.example.com/0.ts",
              start: 0,
              duration: 6,
              sn: 0,
            },
          ],
        },
      }),
    ).toEqual([]);
  });

  it("intercepts window.Hls assignment without polluting non-HLS pages", () => {
    const fakeWindow = {} as WindowWithHls;
    installHlsPrefetchBoost(fakeWindow);

    // Non-enumerable property leaves Object.keys clean on non-HLS pages.
    expect(Object.keys(fakeWindow)).toEqual([]);
    expect(fakeWindow.Hls).toBeUndefined();

    const receivedConfigs: HlsConfig[] = [];
    class FakeHls {
      static Events = {
        MEDIA_ATTACHED: "hlsMediaAttached",
        LEVEL_LOADED: "hlsLevelLoaded",
        DESTROYING: "hlsDestroying",
      };
      static DefaultConfig = {
        loader: class implements HlsLoader {
          load(): void {}
          abort(): void {}
          destroy(): void {}
        },
      };
      on = vi.fn();
      constructor(config?: HlsConfig) {
        if (config) {
          receivedConfigs.push(config);
        }
      }
    }

    fakeWindow.Hls = FakeHls as unknown as HlsConstructorLike;
    const instance = new fakeWindow.Hls({ maxBufferLength: 40 });
    expect(instance).toBeInstanceOf(FakeHls);
    expect(receivedConfigs).toHaveLength(1);
    expect(receivedConfigs[0]?.maxBufferLength).toBe(
      DEFAULT_HLS_BUFFER_OVERRIDES.maxBufferLength,
    );
    expect(typeof receivedConfigs[0]?.fLoader).toBe("function");
  });
});
