import { defineConfig } from "tsdown";

const metadata = `// ==UserScript==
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
// ==/UserScript==`;

export default defineConfig({
  entry: {
    "video-pcdn-guard.user": "src/video-pcdn-guard/main.ts",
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
