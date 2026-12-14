export const TARGET_SEEK_TIME_SECONDS = 5;

type UnknownRecord = Record<string, unknown>;

type PlyrConstructor = (new (
  ...args: never[]
) => unknown) & {
  setup?: (...args: never[]) => unknown;
};

interface PlyrInstanceLike {
  config: UnknownRecord;
  elements?: UnknownRecord;
}

const wrappedConstructors = new WeakSet<PlyrConstructor>();

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPlyrConstructor(value: unknown): value is PlyrConstructor {
  return typeof value === "function";
}

function isPlyrInstance(value: unknown): value is PlyrInstanceLike {
  return isRecord(value) && isRecord(value.config);
}

export function overrideSeekTimeOption(
  options: unknown,
  seekTime = TARGET_SEEK_TIME_SECONDS,
): UnknownRecord {
  if (!isRecord(options)) {
    return { seekTime };
  }

  const nextOptions: UnknownRecord = { ...options, seekTime };
  if ("rewindTime" in options) {
    nextOptions.rewindTime = seekTime;
  }

  return nextOptions;
}

export function wrapPlyrConstructor<T extends PlyrConstructor>(
  plyrCtor: T,
  seekTime = TARGET_SEEK_TIME_SECONDS,
): T {
  if (wrappedConstructors.has(plyrCtor)) {
    return plyrCtor;
  }

  const wrapped = new Proxy(plyrCtor, {
    construct(target, argArray, newTarget) {
      const [media, rawOptions, ...rest] = argArray;
      const nextOptions = overrideSeekTimeOption(rawOptions, seekTime);
      return Reflect.construct(
        target,
        [media, nextOptions, ...rest],
        newTarget,
      );
    },
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (prop === "setup" && typeof value === "function") {
        return function setup(
          targets: unknown,
          rawOptions?: unknown,
          ...rest: unknown[]
        ): unknown {
          const nextOptions = overrideSeekTimeOption(rawOptions, seekTime);
          return Reflect.apply(value, target, [targets, nextOptions, ...rest]);
        };
      }
      return value;
    },
  });

  wrappedConstructors.add(wrapped);
  return wrapped;
}

function updateButtonLabel(
  button: unknown,
  template: unknown,
  seekTime: number,
): void {
  if (!(button instanceof HTMLElement) || typeof template !== "string") {
    return;
  }

  const label = template.replaceAll("{seektime}", String(seekTime));
  if (button.hasAttribute("aria-label")) {
    button.setAttribute("aria-label", label);
  }

  for (const labelElement of button.querySelectorAll(
    ".plyr__tooltip, .plyr__sr-only",
  )) {
    labelElement.textContent = label;
  }
}

export function patchPlyrInstance(
  candidate: unknown,
  seekTime = TARGET_SEEK_TIME_SECONDS,
): boolean {
  if (!isPlyrInstance(candidate)) {
    return false;
  }

  candidate.config.seekTime = seekTime;
  if ("rewindTime" in candidate.config) {
    candidate.config.rewindTime = seekTime;
  }

  const i18n = isRecord(candidate.config.i18n) ? candidate.config.i18n : null;
  const buttons =
    isRecord(candidate.elements) && isRecord(candidate.elements.buttons)
      ? candidate.elements.buttons
      : null;

  if (i18n !== null && buttons !== null) {
    updateButtonLabel(buttons.rewind, i18n.rewind, seekTime);
    updateButtonLabel(buttons.fastForward, i18n.fastForward, seekTime);
  }

  return true;
}

export function patchExistingPlyrInstances(
  root: ParentNode = document,
  seekTime = TARGET_SEEK_TIME_SECONDS,
): number {
  const seen = new Set<unknown>();
  let patchedCount = 0;

  for (const element of root.querySelectorAll("video, audio, .plyr")) {
    const candidate = Reflect.get(element, "plyr");
    if (seen.has(candidate) || !patchPlyrInstance(candidate, seekTime)) {
      continue;
    }

    seen.add(candidate);
    patchedCount += 1;
  }

  return patchedCount;
}

export function observePlyrReadyEvents(
  target: EventTarget = document,
  seekTime = TARGET_SEEK_TIME_SECONDS,
): () => void {
  const handleReady = (event: Event): void => {
    if (!("detail" in event)) {
      return;
    }

    const detail = Reflect.get(event, "detail");
    if (!isRecord(detail)) {
      return;
    }

    patchPlyrInstance(detail.plyr, seekTime);
  };

  target.addEventListener("ready", handleReady, true);
  return () => {
    target.removeEventListener("ready", handleReady, true);
  };
}

export function installPlyrSeekTimeOverride(
  targetWindow: object = window,
  seekTime = TARGET_SEEK_TIME_SECONDS,
): void {
  const existingPlyr = Reflect.get(targetWindow, "Plyr");
  const descriptor = Object.getOwnPropertyDescriptor(targetWindow, "Plyr");
  if (descriptor !== undefined && descriptor.configurable === false) {
    if (isPlyrConstructor(existingPlyr)) {
      try {
        Reflect.set(
          targetWindow,
          "Plyr",
          wrapPlyrConstructor(existingPlyr, seekTime),
        );
      } catch {
        // Ignore read-only global bindings and rely on ready-event/instance patching.
      }
    }
    return;
  }

  let currentPlyr: unknown = isPlyrConstructor(existingPlyr)
    ? wrapPlyrConstructor(existingPlyr, seekTime)
    : existingPlyr;

  Object.defineProperty(targetWindow, "Plyr", {
    configurable: true,
    enumerable: false,
    get() {
      return currentPlyr;
    },
    set(nextValue: unknown) {
      currentPlyr = isPlyrConstructor(nextValue)
        ? wrapPlyrConstructor(nextValue, seekTime)
        : nextValue;
    },
  });
}
