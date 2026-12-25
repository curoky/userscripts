export interface UserscriptMeta {
  readonly name: string;
  readonly namespace: string;
  readonly version: string;
  readonly description: string;
}

export interface UserscriptInput {
  readonly filename: string;
  readonly code: string;
  readonly modified: number;
}

export interface PagesSyncOptions {
  readonly owner: string;
  readonly repo: string;
  readonly pagesBaseUrl: string;
}

export interface GithubContentsItem {
  readonly name: string;
  readonly path: string;
  readonly sha: string;
  readonly size: number;
  readonly type: "file";
  readonly encoding?: "base64";
  readonly content?: string;
}

export interface ViolentmonkeyManifestEntry {
  readonly modified: number;
  readonly filename: string;
  readonly position: number;
}

export interface ViolentmonkeyManifest {
  readonly timestamp: number;
  readonly info: Record<string, ViolentmonkeyManifestEntry>;
}

const METABLOCK_RE =
  /^[ \t]*\/\/\s*==UserScript==\s*\r?\n([\s\S]*?)\r?\n[ \t]*\/\/\s*==\/UserScript==/m;
const META_LINE_RE = /^\/\/\s*@(\S+)(?:\s+(.*))?$/;
const RESERVED_FILENAMES = new Set(["Violentmonkey", "index.html"]);
const textEncoder = new TextEncoder();

/**
 * Matches Violentmonkey's `encodeFilename` implementation (`src/common/string.js`).
 */
export function encodeFilename(name: string): string {
  return name.replace(/[-\\/:*?"<>|%\s]/g, (match) => {
    const code = match.charCodeAt(0).toString(16).padStart(2, "0");
    return `-${code}`;
  });
}

/**
 * Matches Violentmonkey's `getNameURI` implementation (`src/background/utils/script.js`).
 */
export function getNameURI(namespace: string, name: string): string {
  return encodeFilename(`${namespace}\n${name}\n`);
}

export function parseUserscriptMeta(
  code: string,
  filename: string,
): UserscriptMeta {
  const blockMatch = METABLOCK_RE.exec(code);
  if (!blockMatch?.[1]) {
    throw new Error(`Missing ==UserScript== metadata block in ${filename}`);
  }

  let name = "";
  let namespace = "";
  let version = "";
  let description = "";

  for (const rawLine of blockMatch[1].split(/\r?\n/)) {
    const lineMatch = META_LINE_RE.exec(rawLine.trim());
    if (!lineMatch) continue;
    const key = lineMatch[1];
    const value = (lineMatch[2] ?? "").trim();

    if (key === "name" && !name) name = value;
    else if (key === "namespace" && !namespace) namespace = value;
    else if (key === "version" && !version) version = value;
    else if (key === "description" && !description) description = value;
  }

  if (!name) {
    throw new Error(`Missing @name metadata in ${filename}`);
  }

  return { name, namespace, version, description };
}

export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
    const chunk = bytes.subarray(offset, offset + CHUNK_SIZE);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

async function computeGitBlobSha(bytes: Uint8Array): Promise<string> {
  const header = textEncoder.encode(`blob ${bytes.byteLength}\0`);
  const payload = new Uint8Array(header.byteLength + bytes.byteLength);
  payload.set(header, 0);
  payload.set(bytes, header.byteLength);

  const digest = await crypto.subtle.digest("SHA-1", payload);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderIndexHtml(
  options: PagesSyncOptions,
  scripts: readonly {
    readonly filename: string;
    readonly meta: UserscriptMeta;
  }[],
): string {
  const baseUrl = options.pagesBaseUrl.replace(/\/+$/, "");
  const origin = new URL(baseUrl).origin;
  const syncRepoUrl = `${origin}/${options.owner}/${options.repo}`;
  const syncApiBase = `${baseUrl}/api`;
  const githubRepoUrl = `https://github.com/${options.owner}/${options.repo}`;

  const scriptRows = scripts
    .map(({ filename, meta }) => {
      const versionBadge = meta.version
        ? ` <code>v${escapeHtml(meta.version)}</code>`
        : "";
      const description = meta.description
        ? `<p class="desc">${escapeHtml(meta.description)}</p>`
        : "";
      return [
        "        <li>",
        `          <div class="script-head">`,
        `            <a href="./dist/${encodeURIComponent(filename)}">${escapeHtml(meta.name)}</a>${versionBadge}`,
        "          </div>",
        description ? `          ${description}` : "",
        "        </li>",
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(options.owner)}/${escapeHtml(options.repo)} — Violentmonkey Sync</title>
    <style>
      :root {
        color-scheme: light dark;
        font-family: system-ui, -apple-system, sans-serif;
        line-height: 1.5;
      }
      body {
        max-width: 780px;
        margin: 2rem auto;
        padding: 0 1rem;
      }
      h1, h2 {
        line-height: 1.25;
      }
      dl {
        display: grid;
        grid-template-columns: max-content 1fr;
        gap: 0.5rem 1rem;
        padding: 1rem;
        border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
        border-radius: 8px;
      }
      dt {
        font-weight: 600;
      }
      dd {
        margin: 0;
        word-break: break-all;
      }
      code {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 0.92em;
      }
      ul {
        padding-left: 1.25rem;
      }
      li {
        margin-bottom: 0.75rem;
      }
      .desc {
        margin: 0.2rem 0 0;
        opacity: 0.8;
      }
      .note {
        padding: 0.75rem 1rem;
        border-left: 3px solid currentColor;
        background: color-mix(in srgb, currentColor 6%, transparent);
      }
    </style>
  </head>
  <body>
    <h1>${escapeHtml(options.owner)}/${escapeHtml(options.repo)}</h1>
    <p>
      Read-only <a href="${escapeHtml(githubRepoUrl)}">GitHub repository</a> mirror for
      Violentmonkey (v2.50.0+) <strong>GitHub Compatible</strong> sync.
    </p>

    <h2>Violentmonkey Sync Settings</h2>
    <p class="note">
      <strong>Important:</strong> Violentmonkey enables <strong>Sync automatically</strong> by
      default. Uncheck <strong>Sync automatically</strong> <em>before</em> clicking
      <strong>Save</strong> (otherwise saving triggers a bidirectional merge and fails with HTTP
      405 on read-only GitHub Pages), then use <strong>Pull Once</strong> to sync. Note that
      <em>Pull Once</em> moves local scripts not in this repository to the Recycle Bin.
    </p>
    <dl>
      <dt>Sync Service</dt>
      <dd><code>GitHub Compatible</code></dd>
      <dt>Repository URL</dt>
      <dd><code>${escapeHtml(syncRepoUrl)}</code></dd>
      <dt>API Base</dt>
      <dd><code>${escapeHtml(syncApiBase)}</code></dd>
      <dt>Branch</dt>
      <dd>Leave empty (or <code>master</code>)</dd>
      <dt>Path Prefix</dt>
      <dd>Leave empty</dd>
      <dt>Token</dt>
      <dd>Any non-empty placeholder, e.g. <code>readonly</code> (no GitHub PAT required)</dd>
    </dl>

    <h2>Userscripts (${scripts.length})</h2>
    <ul>
${scriptRows}
    </ul>
  </body>
</html>
`;
}

function assertValidFilename(filename: string): void {
  if (
    !filename ||
    filename.includes("/") ||
    filename.includes("\\") ||
    filename.includes("..") ||
    RESERVED_FILENAMES.has(filename)
  ) {
    throw new Error(`Invalid userscript filename: ${filename}`);
  }
}

export async function buildPagesSyncArtifacts(
  inputs: readonly UserscriptInput[],
  options: PagesSyncOptions,
): Promise<Map<string, string>> {
  if (!options.owner.trim() || !options.repo.trim()) {
    throw new Error("Repository owner and name are required");
  }
  if (inputs.length === 0) {
    throw new Error("No userscripts found to publish");
  }

  const sortedInputs = [...inputs].sort((a, b) =>
    a.filename.localeCompare(b.filename),
  );
  const files = new Map<string, string>();
  const repoPrefix = `api/repos/${options.owner}/${options.repo}`;
  const contentsPrefix = `${repoPrefix}/contents`;

  const parsedScripts: {
    readonly filename: string;
    readonly code: string;
    readonly modified: number;
    readonly uri: string;
    readonly meta: UserscriptMeta;
  }[] = [];
  const seenUris = new Set<string>();

  for (const input of sortedInputs) {
    assertValidFilename(input.filename);
    if (!Number.isFinite(input.modified) || input.modified <= 0) {
      throw new Error(
        `Invalid modified timestamp for ${input.filename}: ${input.modified}`,
      );
    }
    const meta = parseUserscriptMeta(input.code, input.filename);
    const uri = getNameURI(meta.namespace, meta.name);
    if (seenUris.has(uri)) {
      throw new Error(
        `Duplicate userscript URI detected for ${input.filename} (${uri})`,
      );
    }
    seenUris.add(uri);
    parsedScripts.push({
      filename: input.filename,
      code: input.code,
      modified: Math.trunc(input.modified),
      uri,
      meta,
    });
  }

  const manifestInfo: Record<string, ViolentmonkeyManifestEntry> = {};
  let latestTimestamp = 0;

  for (const [index, script] of parsedScripts.entries()) {
    manifestInfo[script.uri] = {
      modified: script.modified,
      filename: script.filename,
      position: index + 1,
    };
    if (script.modified > latestTimestamp) {
      latestTimestamp = script.modified;
    }
  }

  const manifest: ViolentmonkeyManifest = {
    timestamp: latestTimestamp,
    info: manifestInfo,
  };
  const manifestText = JSON.stringify(manifest);

  const rawEntries: readonly {
    readonly name: string;
    readonly text: string;
  }[] = [
    { name: "Violentmonkey", text: manifestText },
    ...parsedScripts.map((script) => ({
      name: script.filename,
      text: script.code,
    })),
  ];

  const directoryListing: GithubContentsItem[] = [];

  for (const entry of rawEntries) {
    const bytes = textEncoder.encode(entry.text);
    const sha = await computeGitBlobSha(bytes);
    const baseItem: GithubContentsItem = {
      name: entry.name,
      path: entry.name,
      sha,
      size: bytes.byteLength,
      type: "file",
    };

    directoryListing.push(baseItem);

    const fileItem: GithubContentsItem = {
      ...baseItem,
      encoding: "base64",
      content: bytesToBase64(bytes),
    };
    files.set(`${contentsPrefix}/${entry.name}`, JSON.stringify(fileItem));
  }

  files.set(".nojekyll", "");
  files.set(
    "index.html",
    renderIndexHtml(
      options,
      parsedScripts.map(({ filename, meta }) => ({ filename, meta })),
    ),
  );
  files.set(
    `${repoPrefix}/index.html`,
    JSON.stringify({
      name: options.repo,
      full_name: `${options.owner}/${options.repo}`,
    }),
  );
  files.set(`${contentsPrefix}/index.html`, JSON.stringify(directoryListing));

  for (const script of parsedScripts) {
    files.set(`dist/${script.filename}`, script.code);
  }

  return files;
}
