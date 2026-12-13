/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * RIMU THEME — the single source of truth for every canvas card in this bot.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * `.ping` (chart card), `.dash` (statistics panel) and `.speedtest` (glass
 * card) all import their colours, fonts, backdrop and primitives from here, so
 * the three cards look like they belong to the same product. The written
 * reference lives in `docs/RIMUTHEME.md` — keep both in sync.
 *
 * The look, in one paragraph: a heavily defocused dark gradient (teal → purple
 * → navy) behind frosted-glass panels, one hairline rim per panel, white
 * 900-weight numbers, muted 700-weight labels, and exactly one semantic accent
 * per element (green good / amber warn / red bad / blue info). No neon glow, no
 * drop shadows on text except a single soft one under headline numbers.
 */

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";

const HERE = dirname(fileURLToPath(import.meta.url));
const BUNDLED_FONTS = join(HERE, "..", "..", "assets", "fonts");

/* ─────────────────────────── typography ─────────────────────────── */

/** Family name the bundled faces are registered under. */
export const FONT_FAMILY = "RimuThemeSans";

/** Use this everywhere; it degrades to a system sans if the files are gone. */
export const FONT_STACK = `"${FONT_FAMILY}", Lato, "Segoe UI", Arial, sans-serif`;

/** Lato ships with the project: Light 300, Regular 400, Bold 700, Black 900. */
export const WEIGHTS = {
  light: "300",
  regular: "400",
  bold: "700",
  black: "900",
};

export const FONT_FILES = [
  "Lato-Light.ttf",
  "Lato-Regular.ttf",
  "Lato-Bold.ttf",
  "Lato-Black.ttf",
];

let fontsReady = false;

/** Register the bundled faces once (idempotent, never throws). */
export function ensureFonts() {
  if (fontsReady) return;
  fontsReady = true;
  for (const file of FONT_FILES) {
    try {
      const path = join(BUNDLED_FONTS, file);
      if (!existsSync(path)) continue;
      GlobalFonts.registerFromPath(path, FONT_FAMILY);
    } catch {
      /* a missing face must never break rendering */
    }
  }
}

/* ─────────────────────────── palette ─────────────────────────── */

/**
 * Rimu Theme tokens.
 *
 * The card is drawn on top of a dark blurred backdrop, therefore: text is pure
 * white, secondary text never drops below 40% alpha (below that it becomes
 * unreadable on a phone), and panel fills stay under 8% so the backdrop shows
 * through the "glass".
 */
export const THEME = {
  /** backdrop gradient stops, top-left → bottom-right */
  backdrop: ["#20303a", "#241f3c", "#14192b"],

  /** soft colour blobs that the blur turns into the backdrop */
  blobs: [
    { x: 0.06, y: 0.1, r: 0.42, c: "rgba(58, 138, 118, 0.55)" },
    { x: 0.62, y: 0.02, r: 0.4, c: "rgba(92, 74, 168, 0.5)" },
    { x: 0.94, y: 0.52, r: 0.36, c: "rgba(58, 52, 132, 0.45)" },
    { x: 0.3, y: 0.78, r: 0.44, c: "rgba(46, 96, 132, 0.4)" },
    { x: 0.72, y: 0.96, r: 0.3, c: "rgba(120, 88, 140, 0.32)" },
  ],

  /** blur radius as a fraction of the canvas width */
  blur: 0.06,
  /** corner radius of a panel, in design px */
  radius: 10,

  text: "#FFFFFF",
  label: "rgba(255, 255, 255, 0.80)",
  dim: "rgba(255, 255, 255, 0.60)",
  faint: "rgba(255, 255, 255, 0.40)",

  /** frosted glass surfaces */
  panel: "rgba(255, 255, 255, 0.055)",
  panelRim: "rgba(255, 255, 255, 0.16)",
  hairline: "rgba(255, 255, 255, 0.075)",
  band: "rgba(255, 255, 255, 0.028)",
  track: "rgba(255, 255, 255, 0.14)",
  stack: "rgba(0, 0, 0, 0.78)",

  /** semantic accents — one per meaning, never decorative */
  good: "#37D67A",
  warn: "#E3A63C",
  bad: "#F0606F",
  info: "#63B8FF",
};

/** tone name → accent colour */
export const TONES = {
  good: THEME.good,
  warn: THEME.warn,
  bad: THEME.bad,
  info: THEME.info,
};

/** Render multiplier for every card: 1.5× of the design space. */
export const RIMU_SCALE = 1.5;

/** Map a latency in ms to a tone. */
export function toneOfMs(ms) {
  if (ms < 250) return "good";
  if (ms < 800) return "warn";
  return "bad";
}

/** Map a percentage (0..100) to a tone. */
export function toneOfPct(pct) {
  if (pct < 60) return "good";
  if (pct < 85) return "warn";
  return "bad";
}

/* ─────────────────────────── primitives ─────────────────────────── */

/** Rounded-rectangle path (caller decides fill/stroke). */
export function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

/**
 * Frosted-glass panel: translucent fill + hairline rim. This is the single
 * visual primitive that makes the cards feel like "kaca".
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {{x:number, y:number, w:number, h:number, r?:number,
 *          fill?:string, rim?:string, accent?:string, glow?:boolean}} box
 */
export function glassPanel(ctx, box) {
  const { x, y, w, h } = box;
  const r = box.r ?? THEME.radius;

  ctx.fillStyle = box.fill ?? THEME.panel;
  roundRect(ctx, x, y, w, h, r);
  ctx.fill();

  ctx.strokeStyle = box.rim ?? THEME.panelRim;
  ctx.lineWidth = 1;
  roundRect(ctx, x + 0.5, y + 0.5, w - 1, h - 1, r);
  ctx.stroke();

  /* a 3px accent bar on the left edge, used by metric tiles */
  if (box.accent) {
    ctx.save();
    roundRect(ctx, x, y, w, h, r);
    ctx.clip();
    ctx.fillStyle = box.accent;
    ctx.globalAlpha = 0.9;
    ctx.fillRect(x, y, 3, h);
    ctx.restore();
  }
}

/**
 * Shrink the font size until `str` fits `maxWidth` (never below `min`), then
 * ellipsise as a last resort. Returns the final text, size and width.
 */
export function fitText(
  ctx,
  str,
  { weight = WEIGHTS.bold, size = 22, min = 11, maxWidth } = {},
) {
  let font = size;
  ctx.font = `${weight} ${font}px ${FONT_STACK}`;
  const text = String(str ?? "");
  if (!maxWidth) return { text, font, width: ctx.measureText(text).width };

  while (ctx.measureText(text).width > maxWidth && font > min) {
    font -= 1;
    ctx.font = `${weight} ${font}px ${FONT_STACK}`;
  }
  if (ctx.measureText(text).width <= maxWidth) {
    return { text, font, width: ctx.measureText(text).width };
  }

  let out = text;
  while (out.length > 1) {
    out = out.slice(0, -1);
    const candidate = `${out}…`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      return { text: candidate, font, width: ctx.measureText(candidate).width };
    }
  }
  return { text: "…", font, width: ctx.measureText("…").width };
}

/**
 * Wrap `str` into at most `maxLines` lines of `maxWidth`. Tokens wider than
 * the box (URLs, hashes) are broken character by character instead of
 * overflowing, and truncation is marked with an ellipsis.
 */
export function wrapText(ctx, str, maxWidth, maxLines) {
  const words = String(str ?? "")
    .split(/\s+/)
    .filter(Boolean);
  const lines = [];
  let line = "";

  const flush = () => {
    if (line) {
      lines.push(line);
      line = "";
    }
  };

  for (const word of words) {
    if (lines.length >= maxLines) break;

    if (ctx.measureText(word).width <= maxWidth) {
      const candidate = line ? `${line} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        line = candidate;
        continue;
      }
      flush();
      if (lines.length >= maxLines) break;
      line = word;
      continue;
    }

    flush();
    let rest = word;
    while (rest.length && lines.length < maxLines) {
      let take = rest.length;
      while (take > 1 && ctx.measureText(rest.slice(0, take)).width > maxWidth)
        take--;
      const chunk = rest.slice(0, take);
      rest = rest.slice(take);
      if (!rest) {
        line = chunk;
        break;
      }
      lines.push(chunk);
    }
  }
  if (lines.length < maxLines) flush();

  if (
    lines.length >= maxLines &&
    words.join(" ").length > lines.join("").length
  ) {
    let out = lines[maxLines - 1];
    while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth)
      out = out.slice(0, -1);
    lines[maxLines - 1] = `${out}…`;
  }
  return lines;
}

/** Letter-spaced capitals (the "R I M U R U  M D" kicker of the reference). */
export function trackedText(
  ctx,
  str,
  x,
  y,
  {
    size = 20,
    weight = WEIGHTS.bold,
    spacing = 6,
    color = THEME.dim,
    align = "left",
  } = {},
) {
  ctx.font = `${weight} ${size}px ${FONT_STACK}`;
  ctx.fillStyle = color;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";

  const chars = [...str];
  const widths = chars.map((ch) => ctx.measureText(ch).width);
  const total =
    widths.reduce((a, b) => a + b, 0) + spacing * Math.max(0, chars.length - 1);
  let cx =
    align === "right" ? x - total : align === "center" ? x - total / 2 : x;

  for (let i = 0; i < chars.length; i++) {
    ctx.fillText(chars[i], cx, y);
    cx += widths[i] + spacing;
  }
  return total;
}

/** Draw `str` with the single soft text shadow used on headline numbers. */
export function shadowedText(ctx, str, x, y, { blur = 14, offsetY = 3 } = {}) {
  ctx.shadowColor = "rgba(0, 0, 0, 0.4)";
  ctx.shadowBlur = blur;
  ctx.shadowOffsetY = offsetY;
  ctx.fillText(str, x, y);
  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
}

/* ─────────────────────────── glyphs ─────────────────────────── */

/** The "list / statistics" glyph used by the dashboard header. */
export function drawListGlyph(ctx, x, y, size) {
  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.94)";
  ctx.lineWidth = Math.max(2, size * 0.075);
  ctx.lineCap = "round";
  const rows = [
    { yy: 0.18, x2: 0.62 },
    { yy: 0.42, x2: 0.94 },
    { yy: 0.66, x2: 0.94 },
    { yy: 0.9, x2: 0.62 },
  ];
  for (const r of rows) {
    ctx.beginPath();
    ctx.moveTo(x, y + size * r.yy);
    ctx.lineTo(x + size * 0.2, y + size * r.yy);
    ctx.moveTo(x + size * 0.34, y + size * r.yy);
    ctx.lineTo(x + size * r.x2, y + size * r.yy);
    ctx.stroke();
  }
  ctx.restore();
}

/** The "chart" glyph used by the ping header. */
export function drawChartGlyph(ctx, x, y, size) {
  const s = size;
  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
  ctx.lineWidth = Math.max(2, s * 0.055);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  ctx.beginPath();
  ctx.moveTo(x, y + s * 0.18);
  ctx.lineTo(x, y + s);
  ctx.lineTo(x + s, y + s);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(x + s * 0.1, y + s * 0.72);
  ctx.lineTo(x + s * 0.34, y + s * 0.42);
  ctx.lineTo(x + s * 0.56, y + s * 0.6);
  ctx.lineTo(x + s * 0.92, y + s * 0.1);
  ctx.stroke();
  ctx.restore();
}

/** The "speedometer" glyph used by the speedtest header. */
export function drawGaugeGlyph(ctx, x, y, size) {
  const s = size;
  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
  ctx.lineWidth = Math.max(2, s * 0.07);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  ctx.beginPath();
  ctx.arc(x + s / 2, y + s * 0.78, s * 0.4, Math.PI * 1.08, Math.PI * 1.92);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(x + s * 0.5, y + s * 0.78);
  ctx.lineTo(x + s * 0.72, y + s * 0.42);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(x + s * 0.5, y + s * 0.78, Math.max(2, s * 0.05), 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
  ctx.fill();
  ctx.restore();
}

/* ─────────────────────────── backdrop ─────────────────────────── */

let backdropCache = null;

function buildBackdrop(ctx, w, h) {
  const [a, b, c] = THEME.backdrop;
  const base = ctx.createLinearGradient(0, 0, w * 0.75, h);
  base.addColorStop(0, a);
  base.addColorStop(0.45, b);
  base.addColorStop(1, c);
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.filter = `blur(${Math.round(w * THEME.blur)}px)`;
  for (const blob of THEME.blobs) {
    const bx = w * blob.x;
    const by = h * blob.y;
    const br = w * blob.r;
    const g = ctx.createRadialGradient(bx, by, 0, bx, by, br);
    g.addColorStop(0, blob.c);
    g.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(bx - br, by - br, br * 2, br * 2);
  }
  ctx.restore();

  const vig = ctx.createRadialGradient(
    w / 2,
    h / 2,
    h * 0.35,
    w / 2,
    h / 2,
    h * 1.1,
  );
  vig.addColorStop(0, "rgba(0, 0, 0, 0)");
  vig.addColorStop(1, "rgba(0, 0, 0, 0.38)");
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, w, h);
}

/**
 * Paint the Rimu Theme backdrop. The blur is the expensive step and the result
 * is deterministic, so it is rendered once per canvas size and cached — a card
 * that renders twice (to write its own render time into itself) stays cheap.
 */
export function paintBackdrop(ctx, w, h) {
  if (
    !backdropCache ||
    backdropCache.width !== w ||
    backdropCache.height !== h
  ) {
    const off = createCanvas(w, h);
    buildBackdrop(off.getContext("2d"), w, h);
    backdropCache = off;
  }
  ctx.drawImage(backdropCache, 0, 0);
}

/**
 * Prepare a canvas with the theme already painted: returns the scaled drawing
 * context for a `w × h` design space.
 *
 * @param {number} w design width
 * @param {number} h design height
 * @param {{scale?: number, backdrop?: boolean}} [options]
 */
export function createCardContext(w, h, options = {}) {
  ensureFonts();
  const scale = Math.max(0.5, Math.min(3, Number(options.scale) || RIMU_SCALE));
  const canvas = createCanvas(Math.round(w * scale), Math.round(h * scale));
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  ctx.quality = "bilinear";
  if (options.backdrop !== false) paintBackdrop(ctx, w, h);
  return { canvas, ctx, scale };
}

/** Format a whole number with thin thousands separators ("1,204,331"). */
export function group(n) {
  return Number(n).toLocaleString("en-US");
}

export default {
  THEME,
  TONES,
  FONT_STACK,
  FONT_FAMILY,
  WEIGHTS,
  RIMU_SCALE,
  ensureFonts,
  paintBackdrop,
  createCardContext,
  glassPanel,
  roundRect,
  fitText,
  wrapText,
  trackedText,
  shadowedText,
  drawListGlyph,
  drawChartGlyph,
  drawGaugeGlyph,
  toneOfMs,
  toneOfPct,
  group,
};
