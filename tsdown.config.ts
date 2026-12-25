import { defineConfig } from "tsdown";
import githubTrendingBlacklist from "./src/github-trending-blacklist/userscript.config.ts";
import githubTrendingLanguagePriorities from "./src/github-trending-language-priorities/userscript.config.ts";
import hlsPrefetchBoost from "./src/hls-prefetch-boost/userscript.config.ts";
import jdBillExporter from "./src/jd-bill-exporter/userscript.config.ts";
import plyrSeekTime from "./src/plyr-seek-time/userscript.config.ts";
import videoPcdnGuard from "./src/video-pcdn-guard/userscript.config.ts";

export default defineConfig([
  githubTrendingBlacklist,
  githubTrendingLanguagePriorities,
  hlsPrefetchBoost,
  jdBillExporter,
  plyrSeekTime,
  videoPcdnGuard,
]);
