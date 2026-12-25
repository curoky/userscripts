import {
  FragmentPrefetchCache,
  type PrefetchCacheOptions,
  type PrefetchFragment,
} from "./prefetch-cache.js";

const WRAPPED_HLS = Symbol("hls-prefetch-boost:wrapped");

export const DEFAULT_HLS_BUFFER_OVERRIDES = {
  maxBufferLength: 180,
  maxMaxBufferLength: 600,
  maxBufferSize: 120 * 1000 * 1000,
  backBufferLength: 30,
  startFragPrefetch: true,
  fragLoadingMaxRetry: 6,
  fragLoadingTimeOut: 20_000,
} as const;

export interface HlsLoaderContext {
  url: string;
  type?: string;
  responseType?: string;
  rangeStart?: number;
  rangeEnd?: number;
}

export interface HlsLoaderStats {
  aborted: boolean;
  loaded: number;
  total: number;
  chunkCount: number;
  bwEstimate: number;
  loading: { start: number; first: number; end: number };
  parsing: { start: number; end: number };
  buffering: { start: number; first: number; end: number };
}

export interface HlsLoaderCallbacks {
  onSuccess: (
    response: { url: string; data: ArrayBuffer | string },
    stats: HlsLoaderStats,
    context: HlsLoaderContext,
    networkDetails: unknown,
  ) => void;
  onError: (
    error: { code: number; text: string },
    context: HlsLoaderContext,
    networkDetails: unknown,
    stats: HlsLoaderStats,
  ) => void;
  onTimeout: (
    stats: HlsLoaderStats,
    context: HlsLoaderContext,
    networkDetails: unknown,
  ) => void;
  onAbort?: (
    stats: HlsLoaderStats,
    context: HlsLoaderContext,
    networkDetails: unknown,
  ) => void;
  onProgress?: (
    stats: HlsLoaderStats,
    context: HlsLoaderContext,
    data: ArrayBuffer | string,
    networkDetails: unknown,
  ) => void;
}

export interface HlsLoader {
  stats?: HlsLoaderStats;
  load(
    context: HlsLoaderContext,
    config: unknown,
    callbacks: HlsLoaderCallbacks,
  ): void;
  abort(): void;
  destroy(): void;
}

export type HlsLoaderConstructor = new (config: unknown) => HlsLoader;

export interface HlsConfig extends Record<string, unknown> {
  maxBufferLength?: number;
  maxMaxBufferLength?: number;
  maxBufferSize?: number;
  backBufferLength?: number;
  startFragPrefetch?: boolean;
  fragLoadingMaxRetry?: number;
  fragLoadingTimeOut?: number;
  fLoader?: HlsLoaderConstructor;
  loader?: HlsLoaderConstructor;
}

export interface HlsFragmentLike {
  url?: string;
  start?: number;
  duration?: number;
  sn?: number | string;
  byteRange?: number[];
  byteRangeStartOffset?: number;
  byteRangeEndOffset?: number;
}

export interface HlsInstanceLike {
  on?: (
    event: string,
    listener: (event: string, data: unknown) => void,
  ) => void;
  off?: (
    event: string,
    listener: (event: string, data: unknown) => void,
  ) => void;
  media?: HTMLMediaElement | null;
}

export interface HlsConstructorLike {
  new (config?: HlsConfig): HlsInstanceLike;
  Events?: Record<string, string>;
  DefaultConfig?: {
    loader?: HlsLoaderConstructor;
    fLoader?: HlsLoaderConstructor;
  };
  [WRAPPED_HLS]?: boolean;
}

export interface WindowWithHls extends Window {
  Hls?: HlsConstructorLike;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHlsConstructor(value: unknown): value is HlsConstructorLike {
  return (
    typeof value === "function" &&
    "Events" in value &&
    isPlainRecord((value as HlsConstructorLike).Events)
  );
}

function createStats(byteLength: number, startTime: number): HlsLoaderStats {
  const endTime = performance.now();
  return {
    aborted: false,
    loaded: byteLength,
    total: byteLength,
    chunkCount: 1,
    bwEstimate: 0,
    loading: { start: startTime, first: endTime, end: endTime },
    parsing: { start: endTime, end: endTime },
    buffering: { start: endTime, first: endTime, end: endTime },
  };
}

function isEligibleFragmentContext(context: HlsLoaderContext): boolean {
  if (!context || typeof context.url !== "string" || context.url.length === 0) {
    return false;
  }
  if (
    typeof context.rangeStart === "number" ||
    typeof context.rangeEnd === "number"
  ) {
    return false;
  }
  if (context.responseType && context.responseType !== "arraybuffer") {
    return false;
  }
  return true;
}

export function createPrefetchFragLoader(
  BaseLoader: HlsLoaderConstructor,
  cache: FragmentPrefetchCache,
): HlsLoaderConstructor {
  return class PrefetchFragLoader implements HlsLoader {
    stats: HlsLoaderStats = createStats(0, performance.now());
    private baseLoader: HlsLoader;
    private aborted = false;

    constructor(config: unknown) {
      this.baseLoader = new BaseLoader(config);
    }

    load(
      context: HlsLoaderContext,
      config: unknown,
      callbacks: HlsLoaderCallbacks,
    ): void {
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
      const deliver = (data: ArrayBuffer) => {
        if (this.aborted) {
          return;
        }
        const stats = createStats(data.byteLength, startTime);
        this.stats = stats;
        callbacks.onSuccess({ url: context.url, data }, stats, context, null);
      };

      if (cachedOrPromise instanceof ArrayBuffer) {
        queueMicrotask(() => deliver(cachedOrPromise));
        return;
      }

      cachedOrPromise.then(
        (data) => deliver(data),
        () => {
          if (!this.aborted) {
            this.baseLoader.load(context, config, callbacks);
          }
        },
      );
    }

    abort(): void {
      this.aborted = true;
      this.baseLoader.abort();
    }

    destroy(): void {
      this.aborted = true;
      this.baseLoader.destroy();
    }
  };
}

export function mergeHlsConfig(
  userConfig: unknown,
  HlsCtor: HlsConstructorLike,
  cache: FragmentPrefetchCache,
): HlsConfig {
  const base: HlsConfig = isPlainRecord(userConfig) ? { ...userConfig } : {};

  const maxBufferLength =
    typeof base.maxBufferLength === "number"
      ? Math.max(
          base.maxBufferLength,
          DEFAULT_HLS_BUFFER_OVERRIDES.maxBufferLength,
        )
      : DEFAULT_HLS_BUFFER_OVERRIDES.maxBufferLength;

  const maxMaxBufferLength =
    typeof base.maxMaxBufferLength === "number"
      ? Math.max(
          base.maxMaxBufferLength,
          DEFAULT_HLS_BUFFER_OVERRIDES.maxMaxBufferLength,
        )
      : DEFAULT_HLS_BUFFER_OVERRIDES.maxMaxBufferLength;

  const maxBufferSize =
    typeof base.maxBufferSize === "number"
      ? Math.max(base.maxBufferSize, DEFAULT_HLS_BUFFER_OVERRIDES.maxBufferSize)
      : DEFAULT_HLS_BUFFER_OVERRIDES.maxBufferSize;

  const backBufferLength =
    typeof base.backBufferLength === "number" && base.backBufferLength >= 0
      ? Math.min(
          base.backBufferLength,
          DEFAULT_HLS_BUFFER_OVERRIDES.backBufferLength,
        )
      : DEFAULT_HLS_BUFFER_OVERRIDES.backBufferLength;

  const fragLoadingMaxRetry =
    typeof base.fragLoadingMaxRetry === "number"
      ? Math.max(
          base.fragLoadingMaxRetry,
          DEFAULT_HLS_BUFFER_OVERRIDES.fragLoadingMaxRetry,
        )
      : DEFAULT_HLS_BUFFER_OVERRIDES.fragLoadingMaxRetry;

  const fragLoadingTimeOut =
    typeof base.fragLoadingTimeOut === "number"
      ? Math.max(
          base.fragLoadingTimeOut,
          DEFAULT_HLS_BUFFER_OVERRIDES.fragLoadingTimeOut,
        )
      : DEFAULT_HLS_BUFFER_OVERRIDES.fragLoadingTimeOut;

  const nextConfig: HlsConfig = {
    ...base,
    maxBufferLength,
    maxMaxBufferLength,
    maxBufferSize,
    backBufferLength,
    startFragPrefetch: true,
    fragLoadingMaxRetry,
    fragLoadingTimeOut,
  };

  const BaseLoader =
    base.fLoader ??
    base.loader ??
    HlsCtor.DefaultConfig?.fLoader ??
    HlsCtor.DefaultConfig?.loader;

  if (typeof BaseLoader === "function") {
    nextConfig.fLoader = createPrefetchFragLoader(BaseLoader, cache);
  }

  return nextConfig;
}

export function extractPrefetchFragments(data: unknown): PrefetchFragment[] {
  if (!isPlainRecord(data) || !isPlainRecord(data.details)) {
    return [];
  }

  if (data.details.live === true) {
    return [];
  }

  const rawFragments = data.details.fragments;
  if (!Array.isArray(rawFragments)) {
    return [];
  }

  const result: PrefetchFragment[] = [];
  for (const item of rawFragments as HlsFragmentLike[]) {
    if (!item || typeof item.url !== "string" || item.url.length === 0) {
      continue;
    }
    if (
      (Array.isArray(item.byteRange) && item.byteRange.length > 0) ||
      typeof item.byteRangeStartOffset === "number" ||
      typeof item.byteRangeEndOffset === "number"
    ) {
      continue;
    }
    if (typeof item.start !== "number" || typeof item.duration !== "number") {
      continue;
    }
    if (typeof item.sn !== "number") {
      continue;
    }

    result.push({
      url: item.url,
      start: item.start,
      duration: item.duration,
      sn: item.sn,
    });
  }

  return result;
}

export function attachPrefetchToHlsInstance(
  instance: HlsInstanceLike,
  HlsCtor: HlsConstructorLike,
  cache: FragmentPrefetchCache,
): void {
  if (typeof instance.on !== "function" || !HlsCtor.Events) {
    return;
  }

  const events = HlsCtor.Events;
  let boundMedia: HTMLMediaElement | null = null;
  let lastTimeUpdateMs = 0;

  const syncMediaTime = () => {
    if (boundMedia) {
      cache.updatePlaybackTime(boundMedia.currentTime);
    }
  };

  const onTimeUpdate = () => {
    const now = Date.now();
    if (now - lastTimeUpdateMs < 500) {
      return;
    }
    lastTimeUpdateMs = now;
    syncMediaTime();
  };

  const detachMedia = () => {
    if (!boundMedia) {
      return;
    }
    boundMedia.removeEventListener("seeking", syncMediaTime);
    boundMedia.removeEventListener("seeked", syncMediaTime);
    boundMedia.removeEventListener("timeupdate", onTimeUpdate);
    boundMedia = null;
  };

  const attachMedia = (media: HTMLMediaElement) => {
    if (boundMedia === media) {
      return;
    }
    detachMedia();
    boundMedia = media;
    boundMedia.addEventListener("seeking", syncMediaTime);
    boundMedia.addEventListener("seeked", syncMediaTime);
    boundMedia.addEventListener("timeupdate", onTimeUpdate);
    syncMediaTime();
  };

  if (events.MEDIA_ATTACHED) {
    instance.on(events.MEDIA_ATTACHED, (_event, data) => {
      if (isPlainRecord(data) && data.media instanceof HTMLMediaElement) {
        attachMedia(data.media);
      } else if (instance.media instanceof HTMLMediaElement) {
        attachMedia(instance.media);
      }
    });
  }

  if (events.MEDIA_DETACHING) {
    instance.on(events.MEDIA_DETACHING, () => {
      detachMedia();
    });
  }

  if (events.LEVEL_LOADED) {
    instance.on(events.LEVEL_LOADED, (_event, data) => {
      const fragments = extractPrefetchFragments(data);
      if (fragments.length > 0) {
        cache.updatePlaylist(fragments);
      }
    });
  }

  if (events.DESTROYING) {
    instance.on(events.DESTROYING, () => {
      detachMedia();
      cache.destroy();
    });
  }
}

export function wrapHlsConstructor(
  HlsCtor: HlsConstructorLike,
  cacheOptions?: PrefetchCacheOptions,
): HlsConstructorLike {
  if (HlsCtor[WRAPPED_HLS]) {
    return HlsCtor;
  }

  const wrapped = new Proxy(HlsCtor, {
    construct(target, args, newTarget) {
      const cache = new FragmentPrefetchCache(cacheOptions);
      const nextArgs = [...args];
      nextArgs[0] = mergeHlsConfig(args[0], target, cache);
      const instance = Reflect.construct(
        target,
        nextArgs,
        newTarget,
      ) as HlsInstanceLike;
      attachPrefetchToHlsInstance(instance, target, cache);
      return instance;
    },
    get(target, prop, receiver) {
      if (prop === WRAPPED_HLS) {
        return true;
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  return wrapped;
}

export function installHlsPrefetchBoost(
  targetWindow: WindowWithHls = window,
  cacheOptions?: PrefetchCacheOptions,
): void {
  const existing = targetWindow.Hls;
  if (isHlsConstructor(existing)) {
    targetWindow.Hls = wrapHlsConstructor(existing, cacheOptions);
    return;
  }

  let currentValue: unknown = existing;
  Object.defineProperty(targetWindow, "Hls", {
    configurable: true,
    enumerable: false,
    get() {
      return currentValue;
    },
    set(value: unknown) {
      currentValue = isHlsConstructor(value)
        ? wrapHlsConstructor(value, cacheOptions)
        : value;
    },
  });
}
