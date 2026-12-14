import { defineConfig } from "tsdown";

const metadata = `// ==UserScript==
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
// ==/UserScript==`;

export default defineConfig({
  entry: {
    "plyr-seek-time.user": "src/plyr-seek-time/main.ts",
  },
  clean: true,
  dts: false,
  format: "iife",
  minify: false,
  outDir: "dist",
  outputOptions: {
    banner: metadata,
    entryFileNames: "[name].js",
  },
  platform: "browser",
  sourcemap: false,
  target: "es2024",
});
