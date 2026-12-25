import { defineConfig } from "tsdown";

const metadata = `// ==UserScript==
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
// ==/UserScript==`;

export default defineConfig({
  entry: {
    "hls-prefetch-boost.user": "src/hls-prefetch-boost/main.ts",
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
