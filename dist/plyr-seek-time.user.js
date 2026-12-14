// ==UserScript==
// @name         Plyr Seek Time
// @namespace    https://github.com/curoky/userscripts
// @version      0.1.0
// @description  Override Plyr media player seek step to 5 seconds.
// @author       curoky
// @homepageURL  https://github.com/curoky/userscripts
// @supportURL   https://github.com/curoky/userscripts/issues
// @downloadURL  https://raw.githubusercontent.com/curoky/userscripts/master/dist/plyr-seek-time.user.js
// @updateURL    https://raw.githubusercontent.com/curoky/userscripts/master/dist/plyr-seek-time.user.js
// @match        *://*/*
// @grant        none
// @run-at       document-start
// ==/UserScript==
(function() {

//#region src/plyr-seek-time/plyr-seek-time.ts
	const TARGET_SEEK_TIME_SECONDS = 5;
	const wrappedConstructors = /* @__PURE__ */ new WeakSet();
	function isRecord(value) {
		return typeof value === "object" && value !== null && !Array.isArray(value);
	}
	function isPlyrConstructor(value) {
		return typeof value === "function";
	}
	function isPlyrInstance(value) {
		return isRecord(value) && isRecord(value.config);
	}
	function overrideSeekTimeOption(options, seekTime = 5) {
		if (!isRecord(options)) return { seekTime };
		const nextOptions = {
			...options,
			seekTime
		};
		if ("rewindTime" in options) nextOptions.rewindTime = seekTime;
		return nextOptions;
	}
	function wrapPlyrConstructor(plyrCtor, seekTime = 5) {
		if (wrappedConstructors.has(plyrCtor)) return plyrCtor;
		const wrapped = new Proxy(plyrCtor, {
			construct(target, argArray, newTarget) {
				const [media, rawOptions, ...rest] = argArray;
				const nextOptions = overrideSeekTimeOption(rawOptions, seekTime);
				return Reflect.construct(target, [
					media,
					nextOptions,
					...rest
				], newTarget);
			},
			get(target, prop, receiver) {
				const value = Reflect.get(target, prop, receiver);
				if (prop === "setup" && typeof value === "function") return function setup(targets, rawOptions, ...rest) {
					const nextOptions = overrideSeekTimeOption(rawOptions, seekTime);
					return Reflect.apply(value, target, [
						targets,
						nextOptions,
						...rest
					]);
				};
				return value;
			}
		});
		wrappedConstructors.add(wrapped);
		return wrapped;
	}
	function updateButtonLabel(button, template, seekTime) {
		if (!(button instanceof HTMLElement) || typeof template !== "string") return;
		const label = template.replaceAll("{seektime}", String(seekTime));
		if (button.hasAttribute("aria-label")) button.setAttribute("aria-label", label);
		for (const labelElement of button.querySelectorAll(".plyr__tooltip, .plyr__sr-only")) labelElement.textContent = label;
	}
	function patchPlyrInstance(candidate, seekTime = 5) {
		if (!isPlyrInstance(candidate)) return false;
		candidate.config.seekTime = seekTime;
		if ("rewindTime" in candidate.config) candidate.config.rewindTime = seekTime;
		const i18n = isRecord(candidate.config.i18n) ? candidate.config.i18n : null;
		const buttons = isRecord(candidate.elements) && isRecord(candidate.elements.buttons) ? candidate.elements.buttons : null;
		if (i18n !== null && buttons !== null) {
			updateButtonLabel(buttons.rewind, i18n.rewind, seekTime);
			updateButtonLabel(buttons.fastForward, i18n.fastForward, seekTime);
		}
		return true;
	}
	function patchExistingPlyrInstances(root = document, seekTime = 5) {
		const seen = /* @__PURE__ */ new Set();
		let patchedCount = 0;
		for (const element of root.querySelectorAll("video, audio, .plyr")) {
			const candidate = Reflect.get(element, "plyr");
			if (seen.has(candidate) || !patchPlyrInstance(candidate, seekTime)) continue;
			seen.add(candidate);
			patchedCount += 1;
		}
		return patchedCount;
	}
	function observePlyrReadyEvents(target = document, seekTime = 5) {
		const handleReady = (event) => {
			if (!("detail" in event)) return;
			const detail = Reflect.get(event, "detail");
			if (!isRecord(detail)) return;
			patchPlyrInstance(detail.plyr, seekTime);
		};
		target.addEventListener("ready", handleReady, true);
		return () => {
			target.removeEventListener("ready", handleReady, true);
		};
	}
	function installPlyrSeekTimeOverride(targetWindow = window, seekTime = 5) {
		const existingPlyr = Reflect.get(targetWindow, "Plyr");
		const descriptor = Object.getOwnPropertyDescriptor(targetWindow, "Plyr");
		if (descriptor !== void 0 && descriptor.configurable === false) {
			if (isPlyrConstructor(existingPlyr)) try {
				Reflect.set(targetWindow, "Plyr", wrapPlyrConstructor(existingPlyr, seekTime));
			} catch {}
			return;
		}
		let currentPlyr = isPlyrConstructor(existingPlyr) ? wrapPlyrConstructor(existingPlyr, seekTime) : existingPlyr;
		Object.defineProperty(targetWindow, "Plyr", {
			configurable: true,
			enumerable: false,
			get() {
				return currentPlyr;
			},
			set(nextValue) {
				currentPlyr = isPlyrConstructor(nextValue) ? wrapPlyrConstructor(nextValue, seekTime) : nextValue;
			}
		});
	}

//#endregion
//#region src/plyr-seek-time/main.ts
	installPlyrSeekTimeOverride();
	observePlyrReadyEvents();
	patchExistingPlyrInstances();

//#endregion
})();