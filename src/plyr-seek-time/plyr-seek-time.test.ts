import { beforeEach, describe, expect, it } from "vitest";
import {
  installPlyrSeekTimeOverride,
  observePlyrReadyEvents,
  overrideSeekTimeOption,
  patchExistingPlyrInstances,
  TARGET_SEEK_TIME_SECONDS,
  wrapPlyrConstructor,
} from "./plyr-seek-time.js";

class FakePlyr {
  static defaults = { seekTime: 10 };
  static instances: FakePlyr[] = [];

  media: unknown;
  config: Record<string, unknown>;

  constructor(media: unknown, options: Record<string, unknown> = {}) {
    this.media = media;
    this.config = { ...FakePlyr.defaults, ...options };
    FakePlyr.instances.push(this);
  }

  static setup(targets: unknown, options: Record<string, unknown> = {}) {
    return [new FakePlyr(targets, options)];
  }
}

describe("overrideSeekTimeOption", () => {
  it("overrides seekTime and rewindTime without mutating the original options", () => {
    const original = {
      controls: ["play", "fast-forward"],
      seekTime: 15,
      rewindTime: 15,
    };

    const next = overrideSeekTimeOption(original);

    expect(next).toEqual({
      controls: ["play", "fast-forward"],
      seekTime: TARGET_SEEK_TIME_SECONDS,
      rewindTime: TARGET_SEEK_TIME_SECONDS,
    });
    expect(original.seekTime).toBe(15);
    expect(original.rewindTime).toBe(15);
  });

  it("returns default seekTime when options are missing or invalid", () => {
    expect(overrideSeekTimeOption(undefined)).toEqual({
      seekTime: TARGET_SEEK_TIME_SECONDS,
    });
    expect(overrideSeekTimeOption(null)).toEqual({
      seekTime: TARGET_SEEK_TIME_SECONDS,
    });
    expect(overrideSeekTimeOption(["invalid"])).toEqual({
      seekTime: TARGET_SEEK_TIME_SECONDS,
    });
  });
});

describe("installPlyrSeekTimeOverride", () => {
  beforeEach(() => {
    FakePlyr.instances = [];
  });

  it("intercepts Plyr assignment at document-start and keeps non-Plyr windows clean", () => {
    const fakeWindow: { Plyr?: unknown } = {};
    installPlyrSeekTimeOverride(fakeWindow);

    expect(Object.keys(fakeWindow)).toEqual([]);
    expect(fakeWindow.Plyr).toBeUndefined();

    fakeWindow.Plyr = FakePlyr;

    const PlyrCtor = fakeWindow.Plyr as typeof FakePlyr;
    const video = document.createElement("video");
    const player = new PlyrCtor(video, {
      seekTime: 15,
      rewindTime: 15,
      keyboard: { focused: true, global: true },
    });

    expect(player).toBeInstanceOf(FakePlyr);
    expect(player).toBeInstanceOf(PlyrCtor);
    expect(player.config).toMatchObject({
      seekTime: 5,
      rewindTime: 5,
      keyboard: { focused: true, global: true },
    });
    expect(PlyrCtor.defaults).toBe(FakePlyr.defaults);
  });

  it("wraps an already-loaded Plyr constructor and Plyr.setup", () => {
    const fakeWindow: { Plyr?: unknown } = { Plyr: FakePlyr };
    installPlyrSeekTimeOverride(fakeWindow);

    const PlyrCtor = fakeWindow.Plyr as typeof FakePlyr;
    const players = PlyrCtor.setup("#player", { seekTime: 15 });

    expect(players).toHaveLength(1);
    expect(players[0]?.config.seekTime).toBe(5);
  });

  it("is idempotent when installed or wrapped multiple times", () => {
    const wrappedOnce = wrapPlyrConstructor(FakePlyr);
    const wrappedTwice = wrapPlyrConstructor(wrappedOnce);
    expect(wrappedTwice).toBe(wrappedOnce);

    const fakeWindow: { Plyr?: unknown } = {};
    installPlyrSeekTimeOverride(fakeWindow);
    installPlyrSeekTimeOverride(fakeWindow);
    fakeWindow.Plyr = FakePlyr;

    const PlyrCtor = fakeWindow.Plyr as typeof FakePlyr;
    const player = new PlyrCtor(document.createElement("video"), {
      seekTime: 15,
    });
    expect(player.config.seekTime).toBe(5);
  });
});

describe("observePlyrReadyEvents", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("patches bundled Plyr instances via capture-phase ready events", () => {
    document.body.innerHTML = `
      <div class="plyr">
        <video id="player"></video>
        <button data-plyr="rewind">
          <span class="plyr__sr-only">Rewind 15s</span>
        </button>
        <button data-plyr="fast-forward">
          <span class="plyr__sr-only">Forward 15s</span>
        </button>
      </div>
    `;

    const video = document.querySelector<HTMLVideoElement>("video#player");
    const rewindButton = document.querySelector<HTMLButtonElement>(
      '[data-plyr="rewind"]',
    );
    const fastForwardButton = document.querySelector<HTMLButtonElement>(
      '[data-plyr="fast-forward"]',
    );

    const plyrInstance = {
      config: {
        seekTime: 15,
        i18n: {
          rewind: "Rewind {seektime}s",
          fastForward: "Forward {seektime}s",
        },
      },
      elements: {
        buttons: {
          rewind: rewindButton,
          fastForward: fastForwardButton,
        },
      },
    };

    const stopObserving = observePlyrReadyEvents(document);
    try {
      video?.dispatchEvent(
        new CustomEvent("ready", {
          bubbles: false,
          detail: { plyr: plyrInstance },
        }),
      );
    } finally {
      stopObserving();
    }

    expect(plyrInstance.config.seekTime).toBe(5);
    expect(rewindButton?.querySelector(".plyr__sr-only")?.textContent).toBe(
      "Rewind 5s",
    );
    expect(
      fastForwardButton?.querySelector(".plyr__sr-only")?.textContent,
    ).toBe("Forward 5s");
  });

  it("ignores non-Plyr ready events", () => {
    const stopObserving = observePlyrReadyEvents(document);
    try {
      expect(() => {
        document.dispatchEvent(new Event("ready"));
        document.dispatchEvent(new CustomEvent("ready", { detail: null }));
        document.dispatchEvent(
          new CustomEvent("ready", { detail: { plyr: "not-an-instance" } }),
        );
      }).not.toThrow();
    } finally {
      stopObserving();
    }
  });
});

describe("patchExistingPlyrInstances", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("updates existing Plyr instances and button labels in place without double counting", () => {
    document.body.innerHTML = `
      <div class="plyr">
        <video id="player"></video>
        <button data-plyr="rewind" aria-label="Rewind 15s">
          <span class="plyr__sr-only">Rewind 15s</span>
          <span class="plyr__tooltip">Rewind 15s</span>
        </button>
        <button data-plyr="fast-forward" aria-label="Forward 15s">
          <span class="plyr__sr-only">Forward 15s</span>
          <span class="plyr__tooltip">Forward 15s</span>
        </button>
      </div>
    `;

    const container = document.querySelector<HTMLDivElement>(".plyr");
    const video = document.querySelector<HTMLVideoElement>("video#player");
    const rewindButton = document.querySelector<HTMLButtonElement>(
      '[data-plyr="rewind"]',
    );
    const fastForwardButton = document.querySelector<HTMLButtonElement>(
      '[data-plyr="fast-forward"]',
    );

    expect(container).not.toBeNull();
    expect(video).not.toBeNull();
    expect(rewindButton).not.toBeNull();
    expect(fastForwardButton).not.toBeNull();

    const plyrInstance = {
      config: {
        seekTime: 15,
        rewindTime: 15,
        i18n: {
          rewind: "Rewind {seektime}s",
          fastForward: "Forward {seektime}s",
        },
      },
      elements: {
        buttons: {
          rewind: rewindButton,
          fastForward: fastForwardButton,
        },
      },
    };

    Reflect.set(container as object, "plyr", plyrInstance);
    Reflect.set(video as object, "plyr", plyrInstance);

    const patchedCount = patchExistingPlyrInstances(document);

    expect(patchedCount).toBe(1);
    expect(plyrInstance.config.seekTime).toBe(5);
    expect(plyrInstance.config.rewindTime).toBe(5);
    expect(rewindButton?.getAttribute("aria-label")).toBe("Rewind 5s");
    expect(rewindButton?.querySelector(".plyr__tooltip")?.textContent).toBe(
      "Rewind 5s",
    );
    expect(rewindButton?.querySelector(".plyr__sr-only")?.textContent).toBe(
      "Rewind 5s",
    );
    expect(fastForwardButton?.getAttribute("aria-label")).toBe("Forward 5s");
    expect(
      fastForwardButton?.querySelector(".plyr__tooltip")?.textContent,
    ).toBe("Forward 5s");
    expect(
      fastForwardButton?.querySelector(".plyr__sr-only")?.textContent,
    ).toBe("Forward 5s");
  });

  it("ignores media elements without a valid Plyr instance", () => {
    document.body.innerHTML = "<video></video><audio></audio>";
    const video = document.querySelector("video");
    const audio = document.querySelector("audio");
    Reflect.set(video as object, "plyr", null);
    Reflect.set(audio as object, "plyr", { config: "invalid" });

    expect(patchExistingPlyrInstances(document)).toBe(0);
  });
});
