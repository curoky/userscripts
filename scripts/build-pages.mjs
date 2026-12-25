import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { buildPagesSyncArtifacts } from "./pages-sync.ts";

const OWNER = "curoky";
const REPO = "userscripts";
const PAGES_BASE_URL = `https://${OWNER}.github.io/${REPO}`;

const ROOT_DIR = path.resolve(import.meta.dirname, "..");
const DIST_DIR = path.join(ROOT_DIR, "dist");
const OUTPUT_DIR = path.join(ROOT_DIR, "pages-dist");

function hasUncommittedChanges(relativePath) {
  try {
    const status = execFileSync(
      "git",
      ["status", "--porcelain", "--", relativePath],
      {
        cwd: ROOT_DIR,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();
    return status.length > 0;
  } catch {
    return false;
  }
}

function getFileModifiedMs(relativePath, absolutePath) {
  if (!hasUncommittedChanges(relativePath)) {
    try {
      const stdout = execFileSync(
        "git",
        ["log", "-1", "--format=%ct", "--", relativePath],
        {
          cwd: ROOT_DIR,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        },
      ).trim();
      const seconds = Number(stdout);
      if (Number.isFinite(seconds) && seconds > 0) {
        return seconds * 1000;
      }
    } catch {
      // Fall back to filesystem mtime when git history is unavailable.
    }
  }

  return Math.trunc(statSync(absolutePath).mtimeMs);
}

async function main() {
  const filenames = readdirSync(DIST_DIR)
    .filter((name) => name.endsWith(".user.js"))
    .sort((a, b) => a.localeCompare(b));

  const inputs = filenames.map((filename) => {
    const absolutePath = path.join(DIST_DIR, filename);
    const relativePath = path.posix.join("dist", filename);
    return {
      filename,
      code: readFileSync(absolutePath, "utf8"),
      modified: getFileModifiedMs(relativePath, absolutePath),
    };
  });

  const artifacts = await buildPagesSyncArtifacts(inputs, {
    owner: OWNER,
    repo: REPO,
    pagesBaseUrl: PAGES_BASE_URL,
  });

  rmSync(OUTPUT_DIR, { recursive: true, force: true });

  for (const [relativePath, content] of artifacts) {
    const targetPath = path.join(OUTPUT_DIR, relativePath);
    mkdirSync(path.dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, content, "utf8");
  }

  console.log(
    `Generated ${artifacts.size} files in ${path.relative(ROOT_DIR, OUTPUT_DIR)}/`,
  );
}

await main();
