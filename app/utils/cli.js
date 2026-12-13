/**
 * Copyright (C) 2025-2026 Ryuhan
 * SPDX-License-Identifier: MPL-2.0
 *
 * Pretty terminal UI: banner, panels, progress, prompts.
 * Width-aware, honors NO_COLOR and non-TTY output.
 */

import readline from "node:readline";
import { LogLevel, Pen } from "./logger.js";

export const isTTY = !!process.stdout?.isTTY;

export function useColor() {
  if (process.env.NO_COLOR !== undefined) return false;
  if (process.env.FORCE_COLOR) return true;
  return isTTY;
}

const paint = (code) => (s) => (useColor() ? `\x1b[${code}m${s}\x1b[0m` : s);

export const C = {
  cyan: paint(36),
  blue: paint(34),
  magenta: paint(35),
  green: paint(32),
  yellow: paint(33),
  red: paint(31),
  gray: paint(90),
  bold: paint(1),
  dim: paint(2),
  cyanBr: paint(96),
  magentaBr: paint(95),
  greenBr: paint(92),
};

/** Visible width ignoring ANSI escapes. */
export function vlen(s) {
  return String(s).replace(/\x1b\[[0-9;]*m/g, "").length;
}

export function termWidth() {
  const w = Number(process.stdout?.columns) || 80;
  return Math.max(40, Math.min(w, 100));
}

export function clear() {
  if (isTTY) process.stdout.write("\x1b[2J\x1b[H");
}

const BANNER_BIG = [
  "██████╗ ██╗███╗   ███╗██╗   ██╗██████╗ ██╗   ██╗      ███╗   ███╗██████╗ ",
  "██╔══██╗██║████╗ ████║██║   ██║██╔══██╗██║   ██║      ████╗ ████║██╔══██╗",
  "██████╔╝██║██╔████╔██║██║   ██║██████╔╝██║   ██║█████╗██╔████╔██║██║  ██║",
  "██╔══██╗██║██║╚██╔╝██║██║   ██║██╔══██╗██║   ██║╚════╝██║╚██╔╝██║██║  ██║",
  "██║  ██║██║██║ ╚═╝ ██║╚██████╔╝██║  ██║╚██████╔╝      ██║ ╚═╝ ██║██████╔╝",
  "╚═╝  ╚═╝╚═╝╚═╝     ╚═╝ ╚═════╝ ╚═╝  ╚═╝ ╚═════╝       ╚═╝     ╚═╝╚═════╝ ",
];

const BANNER_GRAD = ["cyanBr", "cyan", "blue", "magenta", "magentaBr", "gray"];

export function banner(sub = "") {
  const w = termWidth();
  const lines = [];
  if (w >= 72) {
    BANNER_BIG.forEach((row, i) => {
      lines.push(C[BANNER_GRAD[Math.min(i, BANNER_GRAD.length - 1)]](row));
    });
  } else {
    lines.push(C.cyanBr(C.bold("RIMURU-MD")));
  }
  if (sub) lines.push(C.gray(sub));
  process.stdout.write(lines.join("\n") + "\n");
}

function wrapRow(row, max) {
  const words = String(row).split(" ");
  const out = [];
  let cur = "";
  for (const wd of words) {
    const trial = cur ? `${cur} ${wd}` : wd;
    if (vlen(trial) > max && cur) {
      out.push(cur);
      cur = wd;
    } else {
      cur = trial;
    }
  }
  if (cur) out.push(cur);
  return out.length ? out : [""];
}

export function panel(title, rows = [], color = "cyan") {
  const w = termWidth();
  const inner = w - 4;
  const paintTitle = C[color] || C.cyan;
  const bar = paintTitle("─".repeat(Math.max(8, inner - vlen(title) - 1)));
  process.stdout.write(`${paintTitle("╭─")} ${paintTitle(C.bold(title))} ${bar}\n`);
  for (const row of rows) {
    for (const line of wrapRow(row, inner)) {
      const pad = " ".repeat(Math.max(0, inner - vlen(line)));
      process.stdout.write(`${paintTitle("│")} ${line}${pad} ${paintTitle("│")}\n`);
    }
  }
  process.stdout.write(`${paintTitle("╰" + "─".repeat(inner + 2))}\n`);
}

export function section(title) {
  const w = termWidth();
  const inner = w - 4;
  const label = ` ${title} `;
  const fill = Math.max(4, inner - vlen(label));
  process.stdout.write(`${C.magenta("╭─")}${C.bold(C.magentaBr(title))}${C.magenta("─".repeat(fill) + "╮")}\n`);
}

export function sectionEnd() {
  const w = termWidth();
  process.stdout.write(`${C.magenta("╰" + "─".repeat(w - 2))}\n`);
}

export function line(text = "") {
  process.stdout.write(`${text}\n`);
}

export function ok(text) {
  line(`${C.green("")} ${text}`);
}

export function fail(text) {
  line(`${C.red("")} ${text}`);
}

export function info(text) {
  line(`${C.cyan("•")} ${text}`);
}

/* ---------- single-line progress ---------- */

let progressActive = false;

export function progress(done, total, label = "") {
  const w = termWidth();
  const pct = total > 0 ? done / total : 0;
  const labelStr = label ? ` ${label}` : "";
  const head = `  [${done}/${total}]`;
  const pctStr = ` ${Math.floor(pct * 100)}%`;
  const barW = Math.max(10, w - vlen(head) - vlen(pctStr) - vlen(labelStr) - 6);
  const fill = Math.round(barW * pct);
  const bar = `${C.greenBr("█".repeat(fill))}${C.gray("░".repeat(Math.max(0, barW - fill)))}`;
  const out = `${head} ${bar}${C.bold(pctStr)}${C.gray(labelStr)}`;
  if (isTTY) {
    process.stdout.write(`\r${out}${" ".repeat(Math.max(0, w - vlen(out) - 1))}`);
  } else {
    process.stdout.write(`${out}\n`);
  }
  progressActive = true;
}

export function progressDone() {
  if (progressActive && isTTY) process.stdout.write("\n");
  progressActive = false;
}

/* ---------- prompt ---------- */

export function ask(question, def = "") {
  const hint = def ? C.gray(` [${def}]`) : "";
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(`${C.cyanBr("masukan nomor:")}${hint} `, (ans) => {
      rl.close();
      resolve(ans.trim() || def);
    });
  });
}

export async function askPhone(def = "") {
  for (;;) {
    const raw = await ask("nomor", def);
    const num = raw.replace(/[^0-9]/g, "");
    if (num.length >= 8 && num.length <= 16) return num;
    line(C.red("  nomor tidak valid, contoh: 6281234567890"));
  }
}

/* ---------- log level ---------- */

export function penFromEnv(prefix) {
  const lvl = String(process.env.LOG_LEVEL || "info").toUpperCase();
  const level = LogLevel[lvl] ?? LogLevel.INFO;
  return new Pen({ prefix, level, format: "HH:mm:ss" });
}
