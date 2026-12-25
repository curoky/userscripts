import { describe, expect, it } from "vitest";
import {
  buildPagesSyncArtifacts,
  encodeFilename,
  type GithubContentsItem,
  getNameURI,
  parseUserscriptMeta,
  type ViolentmonkeyManifest,
} from "./pages-sync.ts";

function decodeBase64Utf8(base64: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

describe("encodeFilename / getNameURI", () => {
  it("matches Violentmonkey URI encoding for URL namespaces and spaced names", () => {
    expect(encodeFilename("a-b/c:d e\n")).toBe("a-2db-2fc-3ad-20e-0a");
    expect(
      getNameURI(
        "https://github.com/curoky/userscripts",
        "GitHub Trending Blacklist",
      ),
    ).toBe(
      "https-3a-2f-2fgithub.com-2fcuroky-2fuserscripts-0aGitHub-20Trending-20Blacklist-0a",
    );
  });

  it("preserves non-ASCII characters such as Chinese titles", () => {
    expect(getNameURI("https://example.com", "测试脚本")).toBe(
      "https-3a-2f-2fexample.com-0a测试脚本-0a",
    );
  });
});

describe("parseUserscriptMeta", () => {
  it("extracts metadata fields from a valid userscript header", () => {
    const code = [
      "// ==UserScript==",
      "// @name         Video PCDN Guard",
      "// @namespace    https://github.com/curoky/userscripts",
      "// @version      0.6.1",
      "// @description  限制斗鱼、虎牙和哔哩哔哩经实测的视频 PCDN，展示本页状态。",
      "// ==/UserScript==",
      "(function () {})();",
    ].join("\r\n");

    expect(parseUserscriptMeta(code, "video-pcdn-guard.user.js")).toEqual({
      name: "Video PCDN Guard",
      namespace: "https://github.com/curoky/userscripts",
      version: "0.6.1",
      description: "限制斗鱼、虎牙和哔哩哔哩经实测的视频 PCDN，展示本页状态。",
    });
  });

  it("throws when the metadata block or @name is missing", () => {
    expect(() => parseUserscriptMeta("console.log(1);", "bad.user.js")).toThrow(
      /Missing ==UserScript==/,
    );
    expect(() =>
      parseUserscriptMeta(
        "// ==UserScript==\n// @version 1.0.0\n// ==/UserScript==",
        "bad.user.js",
      ),
    ).toThrow(/Missing @name/);
    expect(() =>
      parseUserscriptMeta(
        'const x = "// ==UserScript==\\n// @name Fake\\n// ==/UserScript==";',
        "inline.user.js",
      ),
    ).toThrow(/Missing ==UserScript==/);
  });
});

describe("buildPagesSyncArtifacts", () => {
  const options = {
    owner: "curoky",
    repo: "userscripts",
    pagesBaseUrl: "https://curoky.github.io/userscripts",
  };

  it("generates GitHub Contents API files compatible with Violentmonkey sync", async () => {
    const scriptA = [
      "// ==UserScript==",
      "// @name         Plyr Seek Time",
      "// @namespace    https://github.com/curoky/userscripts",
      "// @version      0.1.0",
      "// @description  Override seek step.",
      "// ==/UserScript==",
      "console.log('plyr');",
    ].join("\n");

    const scriptB = [
      "// ==UserScript==",
      "// @name         Video PCDN Guard",
      "// @namespace    https://github.com/curoky/userscripts",
      "// @version      0.6.1",
      "// @description  限制视频 PCDN，展示本页状态。",
      "// ==/UserScript==",
      "console.log('中文内容');",
    ].join("\n");

    const files = await buildPagesSyncArtifacts(
      [
        {
          filename: "video-pcdn-guard.user.js",
          code: scriptB,
          modified: 1_797_872_495_000,
        },
        {
          filename: "plyr-seek-time.user.js",
          code: scriptA,
          modified: 1_797_279_935_000,
        },
      ],
      options,
    );

    expect(files.get(".nojekyll")).toBe("");

    const repoMeta = JSON.parse(
      files.get("api/repos/curoky/userscripts/index.html") ?? "{}",
    );
    expect(repoMeta).toEqual({
      name: "userscripts",
      full_name: "curoky/userscripts",
    });

    const listing = JSON.parse(
      files.get("api/repos/curoky/userscripts/contents/index.html") ?? "[]",
    ) as GithubContentsItem[];
    expect(listing.map((item) => item.name)).toEqual([
      "Violentmonkey",
      "plyr-seek-time.user.js",
      "video-pcdn-guard.user.js",
    ]);
    for (const item of listing) {
      expect(item.type).toBe("file");
      expect(item.sha).toMatch(/^[0-9a-f]{40}$/);
      expect(item.size).toBeGreaterThan(0);
      expect(item.content).toBeUndefined();
    }

    // Verify Violentmonkey meta file decodes cleanly and maps every script filename
    const metaResponse = JSON.parse(
      files.get("api/repos/curoky/userscripts/contents/Violentmonkey") ?? "{}",
    ) as GithubContentsItem;
    expect(metaResponse.encoding).toBe("base64");
    const manifest = JSON.parse(
      decodeBase64Utf8(metaResponse.content ?? ""),
    ) as ViolentmonkeyManifest;

    const plyrUri = getNameURI(
      "https://github.com/curoky/userscripts",
      "Plyr Seek Time",
    );
    const pcdnUri = getNameURI(
      "https://github.com/curoky/userscripts",
      "Video PCDN Guard",
    );

    expect(manifest).toEqual({
      timestamp: 1_797_872_495_000,
      info: {
        [plyrUri]: {
          modified: 1_797_279_935_000,
          filename: "plyr-seek-time.user.js",
          position: 1,
        },
        [pcdnUri]: {
          modified: 1_797_872_495_000,
          filename: "video-pcdn-guard.user.js",
          position: 2,
        },
      },
    });

    // Verify UTF-8 round-trip for Chinese script content
    const pcdnResponse = JSON.parse(
      files.get(
        "api/repos/curoky/userscripts/contents/video-pcdn-guard.user.js",
      ) ?? "{}",
    ) as GithubContentsItem;
    expect(decodeBase64Utf8(pcdnResponse.content ?? "")).toBe(scriptB);

    // Verify raw dist copies and landing page
    expect(files.get("dist/plyr-seek-time.user.js")).toBe(scriptA);
    expect(files.get("dist/video-pcdn-guard.user.js")).toBe(scriptB);

    const indexHtml = files.get("index.html") ?? "";
    expect(indexHtml).toContain("https://curoky.github.io/curoky/userscripts");
    expect(indexHtml).toContain("https://curoky.github.io/userscripts/api");
    expect(indexHtml).toContain("./dist/video-pcdn-guard.user.js");
    expect(indexHtml).toContain("before</em> clicking");
  });

  it("rejects empty input, invalid filenames, invalid timestamps, and duplicate script URIs", async () => {
    await expect(buildPagesSyncArtifacts([], options)).rejects.toThrow(
      /No userscripts/,
    );

    const validCode =
      "// ==UserScript==\n// @name Demo\n// @namespace ns\n// ==/UserScript==\n";
    await expect(
      buildPagesSyncArtifacts(
        [{ filename: "../escape.user.js", code: validCode, modified: 1000 }],
        options,
      ),
    ).rejects.toThrow(/Invalid userscript filename/);

    await expect(
      buildPagesSyncArtifacts(
        [{ filename: "Violentmonkey", code: validCode, modified: 1000 }],
        options,
      ),
    ).rejects.toThrow(/Invalid userscript filename/);

    await expect(
      buildPagesSyncArtifacts(
        [{ filename: "demo.user.js", code: validCode, modified: 0 }],
        options,
      ),
    ).rejects.toThrow(/Invalid modified timestamp/);

    await expect(
      buildPagesSyncArtifacts(
        [
          { filename: "a.user.js", code: validCode, modified: 1000 },
          { filename: "b.user.js", code: validCode, modified: 2000 },
        ],
        options,
      ),
    ).rejects.toThrow(/Duplicate userscript URI/);
  });
});
