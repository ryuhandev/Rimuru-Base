import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function systemPath(name) {
  const dirs = (process.env.PATH ?? "").split(delimiter);
  for (const dir of dirs) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function hasBinary(name) {
  return spawnSync(name, ["-version"], { stdio: "ignore" }).error === undefined;
}

const probeStatic = join(root, "node_modules", "ffprobe-static", "index.js");
if (existsSync(probeStatic)) {
  const src = readFileSync(probeStatic, "utf8");
  if (!src.includes("Termux/Android")) {
    const fallback = process.env.FFPROBE_PATH ?? systemPath("ffprobe");
    const patched = [
      "var os = require('os');",
      "var path = require('path');",
      "var fs = require('fs');",
      "",
      "var platform = os.platform();",
      "if (platform === 'android') platform = 'linux';",
      "",
      "if (platform !== 'darwin' && platform !== 'linux' && platform !== 'win32') {",
      "  console.error('Unsupported platform: ' + os.platform() + '. Falling back to system ffprobe.');",
      "}",
      "",
      "var arch = os.arch();",
      "var ffprobePath = path.join(__dirname, 'bin', platform, arch, platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');",
      "",
      `var fallback = process.env.FFPROBE_PATH || ${JSON.stringify(fallback)};`,
      "if (!fs.existsSync(ffprobePath) && fallback && fs.existsSync(fallback)) {",
      "  ffprobePath = fallback;",
      "}",
      "",
      "exports.path = ffprobePath;",
      "",
    ].join("\n");
    writeFileSync(probeStatic, patched);
    console.log("[fix-termux] patched ffprobe-static");
  }
}

const missing = ["ffmpeg", "ffprobe"].filter((bin) => !hasBinary(bin));
if (missing.length > 0) {
  const hint =
    process.platform === "android"
      ? "pkg install ffmpeg"
      : process.platform === "darwin"
        ? "brew install ffmpeg"
        : "sudo apt install ffmpeg";
  console.warn(`[fix-termux] ${missing.join(", ")} not found on PATH, install it: ${hint}`);
}
