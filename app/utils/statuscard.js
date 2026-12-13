/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 *
 * Canvas renderer for the user status / profile card (anime dashboard).
 *
 * Layout (910x652 design space, rendered at STATUS_CARD_SCALE):
 *
 *   ┌──────────────────────────────────────────────────────────┐
 *   │  ▓▓▓▓ rounded banner (user background / avatar cover) ▓▓ │
 *   │                                                          │
 *   │            ◯avatar     [flag] Country        #ID         │
 *   │                        Name                  vtag        │
 *   │                        Race                              │
 *   │                        ┌ Level N ──────────────────┐     │
 *   │                        │ ████████████░░░░ exp bar   │     │
 *   │                        │ 6,258 Experience Points    │     │
 *   │                        └───────────────────────────┘     │
 *   │  [Pocket Change]       ┌ ¥ yen ┐ ┌ msgs ┐ ┌ cmds ┐       │
 *   │  [Trust Factor]        ┌ ach ┐ ┌ rein ┐ ┌ gacha┐ ┌ warn ┐│
 *   └──────────────────────────────────────────────────────────┘
 *
 * Two things make the card feel native to the user instead of generic:
 *
 *  1. The avatar is horizontally centred in the empty column between the left
 *     buttons and the info panel, exactly like the reference.
 *  2. The whole palette (backdrop, banner rim, avatar ring, level panel, exp
 *     bar, dark cards, buttons) is *derived from the user's own background*
 *     (falling back to the avatar, then to the built-in sky-blue theme), so a
 *     purple wallpaper yields a purple card. Accent colours of the three stat
 *     cards stay semantic (currency / messages / commands) unless
 *     `keepAccents: false` is passed.
 *
 * The style is deliberately flat: solid fills, hairline outlines, one soft
 * text shadow. No glossy overlays, no neon glow.
 */

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas, GlobalFonts, loadImage } from "@napi-rs/canvas";

/* ─────────────────────────── fonts ─────────────────────────── */

/**
 * Lato is the closest match to the reference art: humanist sans, very heavy
 * black weight, flat terminals. The `.ttf` files shipped in `assets/fonts`
 * are used first so the card looks identical on every host; a system Lato
 * install and finally the platform default act as fallbacks.
 */
const FONT_FAMILY = "StatusCardSans";
const FONT_STACK = `"${FONT_FAMILY}", Lato, "Segoe UI", Arial, sans-serif`;

const HERE = dirname(fileURLToPath(import.meta.url));
const BUNDLED_FONTS = join(HERE, "..", "..", "assets", "fonts");

/** font files shipped with the project (bundled copy first). */
const FONT_FILES = [
  "Lato-Light.ttf",
  "Lato-Regular.ttf",
  "Lato-Bold.ttf",
  "Lato-Black.ttf",
];

const SYSTEM_FONT_DIRS = [
  "/usr/share/fonts/truetype/lato",
  "/usr/local/share/fonts/lato",
  "/Library/Fonts",
];

let fontsReady = false;

/** Register the bundled Lato family once (idempotent, never throws). */
function ensureFonts() {
  if (fontsReady) return;
  fontsReady = true;

  const sources = [
    ...FONT_FILES.map((f) => join(BUNDLED_FONTS, f)),
    ...SYSTEM_FONT_DIRS.flatMap((dir) => FONT_FILES.map((f) => join(dir, f))),
  ];
  for (const file of sources) {
    try {
      if (!existsSync(file)) continue;
      GlobalFonts.registerFromPath(file, FONT_FAMILY);
    } catch {
      /* a missing/duplicate face must never break rendering */
    }
  }
}

/* ─────────────────────── colour utilities ─────────────────────── */

/**
 * @param {number} h 0..360
 * @param {number} s 0..1
 * @param {number} l 0..1
 * @param {number} [a] 0..1
 */
function hsl(h, s, l, a) {
  const hue = ((h % 360) + 360) % 360;
  const ss = Math.max(0, Math.min(1, s)) * 100;
  const ll = Math.max(0, Math.min(1, l)) * 100;
  if (a === undefined || a >= 1) {
    return `hsl(${hue.toFixed(1)}, ${ss.toFixed(1)}%, ${ll.toFixed(1)}%)`;
  }
  return `hsla(${hue.toFixed(1)}, ${ss.toFixed(1)}%, ${ll.toFixed(1)}%, ${Math.max(0, a).toFixed(3)})`;
}

/**
 * @param {number} r 0..255
 * @param {number} g 0..255
 * @param {number} b 0..255
 * @returns {[number, number, number]} h in degrees, s and l in 0..1
 */
function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) h = ((bn - rn) / d + 2) * 60;
  else h = ((rn - gn) / d + 4) * 60;
  return [h, s, l];
}

/* ─────────────────────────── theme ─────────────────────────── */

/**
 * Built-in sky-blue palette: used when the user has neither a background nor
 * an avatar image. It is the palette of the reference artwork.
 */
export const DEFAULT_THEME = {
  hue: 199,
  source: "default",
  backdrop: ["#9BDCF7", "#59B4E0", "#0E8AC4"],
  rim: "rgba(170,230,255,0.75)",
  bannerBorder: "#BBE7FF",
  avatarRing: "#BCE3F0",
  panel: "rgba(126,197,229,0.90)",
  panelShade: "rgba(38,86,112,0.10)",
  barTrack: "rgba(24,86,122,0.40)",
  barFill: "#B4E0FA",
  cardFill: "rgba(26,37,54,0.92)",
  cardFillSoft: "rgba(29,41,60,0.90)",
  cardStroke: "rgba(255,255,255,0.06)",
  pocketFill: "rgba(22,50,72,0.58)",
  pocketBorder: "rgba(236,250,255,0.85)",
  trustFill: "rgba(30,44,60,0.90)",
  trustBorder: "rgba(188,228,252,0.45)",
  trustProgress: "#EAF9FF",
  pillFill: "rgba(9,44,68,0.30)",
  pillStroke: "rgba(255,255,255,0.20)",
  textShadow: "rgba(6,44,68,0.45)",
  tint: "rgba(90,175,225,0.16)",
  overlay: 0,
  accent: {
    orange: "#FFB86A",
    orangeDeep: "#C46708",
    blue: "#50A2FF",
    blueDeep: "#1F52C2",
    green: "#05DF72",
    red: "#FF4D58",
    redDeep: "#BB2D36",
  },
};

/** Reference accent set — the semantic colours of the three stat cards. */
const SEMANTIC_ACCENTS = {
  orange: "#FFB86A",
  orangeDeep: "#C46708",
  blue: "#50A2FF",
  blueDeep: "#1F52C2",
  green: "#05DF72",
  red: "#FF4D58",
  redDeep: "#BB2D36",
};

/**
 * Sample an image into a small buffer and work out its dominant hue.
 *
 * Greys are ignored for the hue vote (they would pull every image towards
 * blue-grey), and the vote is weighted by saturation so the "colour the eye
 * remembers" wins over a large neutral area.
 *
 * @param {import("@napi-rs/canvas").Image} img
 * @returns {{hue: number, sat: number, light: number, secondHue: number}|null}
 */
function sampleColor(img) {
  try {
    const n = 32;
    const canvas = createCanvas(n, n);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, n, n);
    const { data } = ctx.getImageData(0, 0, n, n);

    let sx = 0;
    let sy = 0;
    let weight = 0;
    let lightSum = 0;
    let count = 0;
    /** @type {Map<number, number>} */
    const hueBuckets = new Map();

    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a < 32) continue;
      const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
      lightSum += l;
      count++;
      if (s < 0.12 || l < 0.06 || l > 0.96) continue;

      /* circular mean of the hue, weighted by saturation² */
      const w = s * s;
      const rad = (h * Math.PI) / 180;
      sx += Math.cos(rad) * w;
      sy += Math.sin(rad) * w;
      weight += w;

      const bucket = Math.round(h / 15) * 15;
      hueBuckets.set(bucket, (hueBuckets.get(bucket) ?? 0) + w);
    }

    if (count === 0) return null;

    const light = lightSum / count;
    if (weight < 0.05) {
      /* almost greyscale artwork: keep the picture's brightness, no hue */
      return {
        hue: DEFAULT_THEME.hue,
        sat: 0.12,
        light,
        secondHue: DEFAULT_THEME.hue,
      };
    }

    const hue =
      ((Math.atan2(sy / weight, sx / weight) * 180) / Math.PI + 360) % 360;
    const sat = Math.min(1, weight / count / 0.5);

    /* second most popular hue family → used for the secondary accents */
    const sorted = [...hueBuckets.entries()].sort((a, b) => b[1] - a[1]);
    let secondHue = hue;
    for (const [bucket] of sorted) {
      const diff = Math.abs(((bucket - hue + 540) % 360) - 180);
      if (diff > 40) {
        secondHue = bucket;
        break;
      }
    }
    return { hue, sat, light, secondHue };
  } catch {
    return null;
  }
}

/**
 * Build the card palette from one or two images.
 *
 * @param {import("@napi-rs/canvas").Image|null} background
 * @param {import("@napi-rs/canvas").Image|null} avatar
 * @param {{keepAccents?: boolean, theme?: Partial<typeof DEFAULT_THEME>}} [options]
 * @returns {typeof DEFAULT_THEME}
 */
export function buildTheme(background, avatar, options = {}) {
  if (options.theme) return { ...DEFAULT_THEME, ...options.theme };

  const bg = background ? sampleColor(background) : null;
  const av = avatar ? sampleColor(avatar) : null;
  /* the wallpaper wins; the avatar only fills in when there is no wallpaper */
  const primary = bg ?? av;
  if (!primary) return { ...DEFAULT_THEME };

  const { hue, secondHue } = primary;
  const sat = Math.max(0.22, Math.min(0.9, primary.sat));
  /* hue of the *background*, not of that one bright pixel cluster */
  const H = hue;

  const keepAccents = options.keepAccents !== false;
  const accents = keepAccents
    ? SEMANTIC_ACCENTS
    : {
        orange: hsl(secondHue + 20, 0.85, 0.72),
        orangeDeep: hsl(secondHue + 20, 0.85, 0.42),
        blue: hsl(H + 18, 0.85, 0.68),
        blueDeep: hsl(H + 18, 0.8, 0.42),
        green: hsl(H - 60, 0.7, 0.62),
        red: "#FF4D58",
        redDeep: "#BB2D36",
      };

  return {
    hue: H,
    source: bg ? "background" : "avatar",
    /* flat three-stop backdrop: light at the top-left, deeper at the bottom */
    backdrop: [
      hsl(H, sat * 0.75, 0.8),
      hsl(H, sat, 0.58),
      hsl(H + 6, sat * 0.95, 0.4),
    ],
    rim: hsl(H, sat * 0.55, 0.9, 0.7),
    bannerBorder: hsl(H, sat * 0.6, 0.88),
    avatarRing: hsl(H, sat * 0.3, 0.9),
    /* the level panel darkens on bright artwork so white type stays readable */
    panel: hsl(
      H,
      sat * 0.42,
      Math.max(0.44, Math.min(0.7, 0.74 - primary.light * 0.32)),
      0.9,
    ),
    panelShade: hsl(H + 200, 0.4, 0.15, 0.1),
    barTrack: hsl(H, sat * 0.5, 0.3, 0.42),
    barFill: hsl(H, sat * 0.35, 0.86),
    cardFill: hsl(H, sat * 0.4, 0.16, 0.92),
    cardFillSoft: hsl(H, sat * 0.4, 0.19, 0.9),
    cardStroke: "rgba(255,255,255,0.06)",
    pocketFill: hsl(H, sat * 0.25, 0.22, 0.58),
    pocketBorder: hsl(H, sat * 0.2, 0.94, 0.88),
    trustFill: hsl(H, sat * 0.3, 0.22, 0.9),
    trustBorder: hsl(H, sat * 0.4, 0.85, 0.45),
    trustProgress: hsl(H, sat * 0.3, 0.95),
    pillFill: hsl(H, sat * 0.4, 0.18, 0.3),
    pillStroke: "rgba(255,255,255,0.20)",
    /* brighter artwork gets a stronger (still soft) text shadow */
    textShadow: hsl(
      H,
      0.65,
      0.14,
      Math.max(0.42, Math.min(0.68, 0.34 + primary.light * 0.34)),
    ),
    tint: hsl(H, sat * 0.85, 0.52, 0.4),
    /* bright wallpapers get a flat shade so white type always stays legible */
    overlay: Math.max(0, Math.min(0.56, (primary.light - 0.3) * 0.92)),
    accent: accents,
  };
}

/* ──────────────────────── design space ─────────────────────── */

const W = 910;
const H = 652;

/** Render scale: 1 = reference size, 1.5 = slightly HD (default). */
export const STATUS_CARD_SCALE = 1.5;

const L = {
  card: { x: 0, y: 0, w: W, h: H, r: 20 },
  banner: { x: 18, y: 18, w: W - 36, h: 264, r: 17 },
  /* horizontally centred between the left button column (45..264) and the
   * info panel / stat cards (285..906) — the reference position. */
  avatar: { cx: 154, cy: 320, r: 96, ring: 6 },
  info: { x: 285 },
  pill: {
    x: 285,
    y: 307,
    h: 22,
    r: 7,
    flagW: 24,
    flagH: 12,
    gap: 19,
    padL: 4,
    padR: 9,
    size: 14,
  },
  name: { y: 367, size: 38, maxW: 330 },
  race: { y: 392, size: 18, maxW: 250 },
  id: { right: W - 44, y: 340, size: 29, track: 2, maxW: 150 },
  vtag: { right: W - 44, y: 357, size: 14, track: 1.5, maxW: 150 },
  button: {
    x: 45,
    w: 219,
    h1: 38,
    h2: 32,
    r: 9,
    y1: 459,
    y2: 509,
    size: 17,
    sizeTrust: 15,
  },
  panel: { x: 285, y: 419, w: 583, h: 83, r: 13 },
  panelPad: 21,
  level: { y: 447, size: 26 },
  bar: { y: 456, h: 11, r: 5.5 },
  xp: { y: 487, size: 16 },
  statsW: 579,
  big: { y: 517, h: 60, gap: 10, r: 11, valueSize: 19, valueSizeMax: 23 },
  mini: { y: 593, h: 36, gap: 9, r: 9, tile: 36, icon: 21 },
};

/* ─────────────────────────── helpers ─────────────────────────── */

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @param {number} r
 */
function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/**
 * Rounded rectangle with one side squared off (mini-card icon tiles).
 */
function tabRect(ctx, x, y, w, h, r, side = "left") {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (side === "left") {
    ctx.moveTo(x, y);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x + w, y + h);
    ctx.lineTo(x, y + h);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + rr, y, rr);
  } else {
    ctx.moveTo(x, y);
    ctx.lineTo(x + w - rr, y);
    ctx.arcTo(x + w, y, x + w, y + rr, rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
    ctx.lineTo(x, y + h);
  }
  ctx.closePath();
}

/**
 * Draw an image "object-fit: cover" inside a box.
 *
 * `focusY` (0..1) picks which part of the image survives the crop: 0.5 is the
 * centre, lower values keep more of the top (where faces usually are).
 */
function drawCover(ctx, img, x, y, w, h, focusY = 0.5) {
  const ir = img.width / img.height;
  const br = w / h;
  let sx = 0;
  let sy = 0;
  let sw = img.width;
  let sh = img.height;
  if (ir > br) {
    sw = img.height * br;
    sx = (img.width - sw) / 2;
  } else {
    sh = img.width / br;
    sy = Math.max(0, Math.min(img.height - sh, (img.height - sh) * focusY));
  }
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

/**
 * Shrink a font size until `text` fits `maxWidth`, then hard-truncate with an
 * ellipsis as a last resort so values can never bleed out of their card.
 * @returns {{ size: number, text: string }}
 */
function fitText(ctx, text, opts) {
  const { weight, family, size, minSize, maxWidth } = opts;
  const str = String(text ?? "");
  let current = size;
  while (current > minSize) {
    ctx.font = `${weight} ${current}px ${family}`;
    if (ctx.measureText(str).width <= maxWidth)
      return { size: current, text: str };
    current -= 1;
  }
  ctx.font = `${weight} ${current}px ${family}`;
  if (ctx.measureText(str).width <= maxWidth)
    return { size: current, text: str };
  let cut = str;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return { size: current, text: `${cut}…` };
}

/** Draw text with the theme's soft shadow (used over the light backdrop). */
function text(ctx, theme, str, x, y, opts) {
  const {
    weight = 700,
    size = 18,
    color = "#FFFFFF",
    align = "left",
    baseline = "alphabetic",
    shadow = false,
    alpha = 1,
  } = opts || {};
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = `${weight} ${size}px ${FONT_STACK}`;
  ctx.textAlign = align;
  ctx.textBaseline = baseline;
  if (shadow) {
    ctx.shadowColor = theme.textShadow;
    ctx.shadowBlur = size * 0.26;
    ctx.shadowOffsetY = Math.max(1, size * 0.05);
  }
  ctx.fillStyle = color;
  ctx.fillText(str, x, y);
  ctx.restore();
}

/**
 * Like {@link text} but with manual letter tracking (the reference sets the
 * account id / vtag with visible spacing).
 */
function trackedText(ctx, theme, str, x, y, opts) {
  const {
    weight = 900,
    size = 16,
    color = "#FFFFFF",
    align = "right",
    tracking = 2,
    shadow = false,
    alpha = 1,
  } = opts || {};
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = `${weight} ${size}px ${FONT_STACK}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  if (shadow) {
    ctx.shadowColor = theme.textShadow;
    ctx.shadowBlur = size * 0.26;
    ctx.shadowOffsetY = Math.max(1, size * 0.05);
  }
  const chars = [...str];
  const widths = chars.map((ch) => ctx.measureText(ch).width);
  const total =
    widths.reduce((a, b) => a + b, 0) + tracking * (chars.length - 1);
  let px =
    align === "right" ? x - total : align === "center" ? x - total / 2 : x;
  ctx.fillStyle = color;
  chars.forEach((ch, i) => {
    ctx.fillText(ch, px, y);
    px += widths[i] + tracking;
  });
  ctx.restore();
}

/**
 * Stroke a rounded-rect perimeter partially (0..1). Draws the dim outline
 * first, then the bright fraction clockwise from the top-left corner.
 */
function strokeProgressRect(ctx, x, y, w, h, r, progress, dim, bright, lw) {
  ctx.save();
  ctx.lineWidth = lw;
  ctx.strokeStyle = dim;
  roundRect(ctx, x, y, w, h, r);
  ctx.stroke();
  ctx.restore();
  if (progress <= 0) return;

  const pts = [];
  const seg = (a, b, steps) => {
    for (let i = 0; i <= steps; i++) {
      pts.push([
        a[0] + (b[0] - a[0]) * (i / steps),
        a[1] + (b[1] - a[1]) * (i / steps),
      ]);
    }
  };
  const arc = (cx, cy, start, end, steps) => {
    for (let i = 0; i <= steps; i++) {
      const ang = start + (end - start) * (i / steps);
      pts.push([cx + Math.cos(ang) * r, cy + Math.sin(ang) * r]);
    }
  };
  seg([x + r, y], [x + w - r, y], 20);
  arc(x + w - r, y + r, -Math.PI / 2, 0, 8);
  seg([x + w, y + r], [x + w, y + h - r], 8);
  arc(x + w - r, y + h - r, 0, Math.PI / 2, 8);
  seg([x + w - r, y + h], [x + r, y + h], 20);
  arc(x + r, y + h - r, Math.PI / 2, Math.PI, 8);
  seg([x, y + h - r], [x, y + r], 8);
  arc(x + r, y + r, Math.PI, Math.PI * 1.5, 8);

  const count = Math.max(2, Math.floor(pts.length * Math.min(progress, 1)));
  ctx.save();
  ctx.strokeStyle = bright;
  ctx.lineWidth = lw;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < count; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.stroke();
  ctx.restore();
}

/* ─────────────────────────── backdrops ─────────────────────────── */

/**
 * Geometric "anime background" pattern: soft rings, halftone dots and
 * four-point sparkles. Only used for the procedural banner; kept very faint so
 * the flat look is preserved.
 */
function paintPattern(ctx, x, y, w, h, opts) {
  const { alpha = 0.1, color = "#FFFFFF", scale = 1 } = opts || {};
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;

  const rings = [
    [x + w * 0.12, y + h * 0.3, 86],
    [x + w * 0.12, y + h * 0.3, 58],
    [x + w * 0.82, y + h * 0.9, 120],
    [x + w * 0.62, y + h * 0.18, 46],
  ];
  for (const [cx, cy, r] of rings) {
    ctx.lineWidth = 3 * scale;
    ctx.beginPath();
    ctx.arc(cx, cy, r * scale, 0, Math.PI * 2);
    ctx.stroke();
  }

  const sparkle = (cx, cy, s) => {
    ctx.beginPath();
    ctx.moveTo(cx, cy - s);
    ctx.quadraticCurveTo(cx + s * 0.18, cy - s * 0.18, cx + s, cy);
    ctx.quadraticCurveTo(cx + s * 0.18, cy + s * 0.18, cx, cy + s);
    ctx.quadraticCurveTo(cx - s * 0.18, cy + s * 0.18, cx - s, cy);
    ctx.quadraticCurveTo(cx - s * 0.18, cy - s * 0.18, cx, cy - s);
    ctx.fill();
  };
  sparkle(x + w * 0.08, y + h * 0.72, 13 * scale);
  sparkle(x + w * 0.9, y + h * 0.22, 10 * scale);
  sparkle(x + w * 0.52, y + h * 0.86, 8 * scale);

  for (let i = 0; i < 7; i++) {
    for (let j = 0; j < 4; j++) {
      const cx = x + w * 0.3 + i * 15 * scale;
      const cy = y + h * 0.32 + j * 15 * scale;
      ctx.beginPath();
      ctx.arc(cx, cy, 2.4 * scale, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

/**
 * Full-bleed backdrop: the user's background (blurred, tinted with the theme)
 * or the flat three-stop sky gradient of the reference.
 */
function paintBackdrop(ctx, theme, img) {
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, theme.backdrop[0]);
  g.addColorStop(0.55, theme.backdrop[1]);
  g.addColorStop(1, theme.backdrop[2]);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  if (img) {
    /* the wallpaper itself, copied over the whole card and blurred: the body of
     * the card literally *is* the user's artwork, just out of focus. */
    ctx.save();
    ctx.filter = "blur(28px)";
    drawCover(ctx, img, -60, -60, W + 120, H + 120);
    ctx.restore();

    /* thin colour wash so the blur keeps the theme's hue and never turns grey */
    ctx.fillStyle = theme.tint;
    ctx.fillRect(0, 0, W, H);
  }

  /* bright artwork → flat shade, so the white type keeps its contrast */
  if (theme.overlay > 0.001) {
    ctx.fillStyle = hsl(theme.hue, 0.55, 0.1, theme.overlay);
    ctx.fillRect(0, 0, W, H);
  }

  /* very light bottom shading so the dark cards keep their contrast */
  const bottom = ctx.createLinearGradient(0, H * 0.55, 0, H);
  bottom.addColorStop(0, "rgba(0,0,0,0)");
  bottom.addColorStop(1, "rgba(0,0,0,0.16)");
  ctx.fillStyle = bottom;
  ctx.fillRect(0, 0, W, H);
}

/**
 * The wide rounded banner at the top: the user's background art, or the avatar
 * art, or (last resort) a flat themed illustration.
 */
function paintBanner(ctx, theme, img) {
  const { x, y, w, h, r } = L.banner;

  ctx.save();
  roundRect(ctx, x, y, w, h, r);
  ctx.clip();

  if (img) {
    drawCover(ctx, img, x, y, w, h, 0.34);
  } else {
    const g = ctx.createLinearGradient(x, y, x + w, y + h);
    g.addColorStop(0, theme.backdrop[0]);
    g.addColorStop(0.5, theme.backdrop[1]);
    g.addColorStop(1, theme.backdrop[2]);
    ctx.fillStyle = g;
    ctx.fillRect(x, y, w, h);
    paintPattern(ctx, x, y, w, h, { alpha: 0.1 });
  }
  ctx.restore();

  /* flat light outline — the reference's signature border */
  ctx.save();
  ctx.strokeStyle = theme.bannerBorder;
  ctx.lineWidth = 2.5;
  roundRect(ctx, x, y, w, h, r);
  ctx.stroke();
  ctx.restore();
}

/* ─────────────────────────── icons ─────────────────────────── */

/** ¥ mark (vector, so it scales cleanly as a watermark). */
function iconYen(ctx, cx, cy, s, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = s * 0.12;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(cx - s * 0.34, cy - s * 0.42);
  ctx.lineTo(cx, cy + s * 0.02);
  ctx.lineTo(cx + s * 0.34, cy - s * 0.42);
  ctx.moveTo(cx, cy + s * 0.02);
  ctx.lineTo(cx, cy + s * 0.46);
  ctx.moveTo(cx - s * 0.3, cy + s * 0.1);
  ctx.lineTo(cx + s * 0.3, cy + s * 0.1);
  ctx.moveTo(cx - s * 0.3, cy + s * 0.28);
  ctx.lineTo(cx + s * 0.3, cy + s * 0.28);
  ctx.stroke();
  ctx.restore();
}

/** Three stacked message lines. */
function iconMessage(ctx, cx, cy, s, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = s * 0.15;
  ctx.lineCap = "round";
  const rows = [
    [-0.28, 0.86],
    [0, 0.62],
    [0.28, 0.44],
  ];
  for (const [dy, len] of rows) {
    ctx.beginPath();
    ctx.moveTo(cx - s * 0.42, cy + dy * s);
    ctx.lineTo(cx - s * 0.42 + s * len, cy + dy * s);
    ctx.stroke();
  }
  ctx.restore();
}

/** Terminal prompt ">_". */
function iconTerminal(ctx, cx, cy, s, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = s * 0.13;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(cx - s * 0.4, cy - s * 0.3);
  ctx.lineTo(cx - s * 0.06, cy);
  ctx.lineTo(cx - s * 0.4, cy + s * 0.3);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx + s * 0.06, cy + s * 0.3);
  ctx.lineTo(cx + s * 0.4, cy + s * 0.3);
  ctx.stroke();
  ctx.restore();
}

function iconTrophy(ctx, cx, cy, s, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = s * 0.12;
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(cx - s * 0.42, cy - s * 0.5);
  ctx.lineTo(cx + s * 0.42, cy - s * 0.5);
  ctx.lineTo(cx + s * 0.3, cy + s * 0.08);
  ctx.lineTo(cx - s * 0.3, cy + s * 0.08);
  ctx.closePath();
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx - s * 0.44, cy - s * 0.32, s * 0.2, Math.PI * 0.5, Math.PI * 1.5);
  ctx.moveTo(cx + s * 0.44, cy - s * 0.12);
  ctx.arc(cx + s * 0.44, cy - s * 0.32, s * 0.2, Math.PI * 1.5, Math.PI * 0.5);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx, cy + s * 0.08);
  ctx.lineTo(cx, cy + s * 0.34);
  ctx.moveTo(cx - s * 0.28, cy + s * 0.48);
  ctx.lineTo(cx + s * 0.28, cy + s * 0.48);
  ctx.stroke();
  ctx.restore();
}

function iconRecycle(ctx, cx, cy, s, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = s * 0.12;
  ctx.lineCap = "round";
  const r = s * 0.36;
  const arcs = [
    [Math.PI * 0.62, Math.PI * 1.42],
    [Math.PI * 1.62, Math.PI * 0.42],
  ];
  for (const [from, to] of arcs) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, from, to);
    ctx.stroke();

    const tangent = to + Math.PI / 2;
    const tipX = cx + Math.cos(to) * r;
    const tipY = cy + Math.sin(to) * r;
    const size = s * 0.22;
    ctx.beginPath();
    ctx.moveTo(
      tipX + Math.cos(tangent) * size,
      tipY + Math.sin(tangent) * size,
    );
    ctx.lineTo(
      tipX + Math.cos(tangent - Math.PI * 0.62) * size,
      tipY + Math.sin(tangent - Math.PI * 0.62) * size,
    );
    ctx.lineTo(
      tipX + Math.cos(tangent + Math.PI * 0.62) * size,
      tipY + Math.sin(tangent + Math.PI * 0.62) * size,
    );
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function iconTicket(ctx, cx, cy, s, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = s * 0.11;
  ctx.lineJoin = "round";
  roundRect(ctx, cx - s * 0.46, cy - s * 0.32, s * 0.92, s * 0.64, s * 0.12);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - s * 0.12, cy - s * 0.32);
  ctx.lineTo(cx - s * 0.12, cy + s * 0.32);
  ctx.stroke();
  ctx.restore();
}

function iconWarning(ctx, cx, cy, s, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = s * 0.11;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(cx, cy - s * 0.48);
  ctx.lineTo(cx + s * 0.52, cy + s * 0.42);
  ctx.lineTo(cx - s * 0.52, cy + s * 0.42);
  ctx.closePath();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx, cy - s * 0.16);
  ctx.lineTo(cx, cy + s * 0.1);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy + s * 0.27, s * 0.055, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/* ─────────────────────────── flags ─────────────────────────── */

/** ISO code → display name for the flag pill. */
const FLAG_NAMES = {
  ID: "Indonesia",
  US: "United States",
  JP: "Japan",
  KR: "South Korea",
  CN: "China",
  GB: "United Kingdom",
  DE: "Germany",
  FR: "France",
  RU: "Russia",
  ES: "Spain",
  BR: "Brazil",
  CA: "Canada",
  AU: "Australia",
  AQ: "Antarctica",
};

/** Simplified flag painters (x, y = top-left, w x h = flag box). */
const FLAG_PAINTERS = {
  ID: (c, x, y, w, h) => {
    c.fillStyle = "#E1251B";
    c.fillRect(x, y, w, h / 2);
    c.fillStyle = "#FFFFFF";
    c.fillRect(x, y + h / 2, w, h / 2);
  },
  US: (c, x, y, w, h) => {
    for (let i = 0; i < 7; i++) {
      c.fillStyle = i % 2 ? "#FFFFFF" : "#B22234";
      c.fillRect(x, y + (i * h) / 7, w, h / 7);
    }
    c.fillStyle = "#3C3B6E";
    c.fillRect(x, y, w * 0.45, (h * 4) / 7);
  },
  JP: (c, x, y, w, h) => {
    c.fillStyle = "#FFFFFF";
    c.fillRect(x, y, w, h);
    c.fillStyle = "#BC002D";
    c.beginPath();
    c.arc(x + w / 2, y + h / 2, Math.min(w, h) * 0.3, 0, Math.PI * 2);
    c.fill();
  },
  KR: (c, x, y, w, h) => {
    c.fillStyle = "#FFFFFF";
    c.fillRect(x, y, w, h);
    c.fillStyle = "#CD2E3A";
    c.beginPath();
    c.arc(x + w / 2, y + h / 2, Math.min(w, h) * 0.28, Math.PI, Math.PI * 2);
    c.fill();
    c.fillStyle = "#0047A0";
    c.beginPath();
    c.arc(x + w / 2, y + h / 2, Math.min(w, h) * 0.28, 0, Math.PI);
    c.fill();
  },
  CN: (c, x, y, w, h) => {
    c.fillStyle = "#EE1C25";
    c.fillRect(x, y, w, h);
    c.fillStyle = "#FFDE00";
    c.beginPath();
    c.arc(x + w * 0.24, y + h * 0.32, Math.min(w, h) * 0.15, 0, Math.PI * 2);
    c.fill();
  },
  GB: (c, x, y, w, h) => {
    c.fillStyle = "#012169";
    c.fillRect(x, y, w, h);
    c.strokeStyle = "#FFFFFF";
    c.lineWidth = Math.max(2, h * 0.22);
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(x + w, y + h);
    c.moveTo(x + w, y);
    c.lineTo(x, y + h);
    c.stroke();
    c.strokeStyle = "#C8102E";
    c.lineWidth = Math.max(2, h * 0.1);
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(x + w, y + h);
    c.moveTo(x + w, y);
    c.lineTo(x, y + h);
    c.stroke();
    c.fillStyle = "#FFFFFF";
    c.fillRect(x + w * 0.4, y, w * 0.2, h);
    c.fillRect(x, y + h * 0.38, w, h * 0.24);
    c.fillStyle = "#C8102E";
    c.fillRect(x + w * 0.44, y, w * 0.12, h);
    c.fillRect(x, y + h * 0.43, w, h * 0.14);
  },
  DE: (c, x, y, w, h) => {
    ["#000000", "#DD0000", "#FFCE00"].forEach((col, i) => {
      c.fillStyle = col;
      c.fillRect(x, y + (i * h) / 3, w, h / 3);
    });
  },
  FR: (c, x, y, w, h) => {
    ["#002395", "#FFFFFF", "#ED2939"].forEach((col, i) => {
      c.fillStyle = col;
      c.fillRect(x + (i * w) / 3, y, w / 3, h);
    });
  },
  RU: (c, x, y, w, h) => {
    ["#FFFFFF", "#0039A6", "#D52B1E"].forEach((col, i) => {
      c.fillStyle = col;
      c.fillRect(x, y + (i * h) / 3, w, h / 3);
    });
  },
  ES: (c, x, y, w, h) => {
    c.fillStyle = "#AA151B";
    c.fillRect(x, y, w, h);
    c.fillStyle = "#F1BF00";
    c.fillRect(x, y + h * 0.25, w, h * 0.5);
  },
  BR: (c, x, y, w, h) => {
    c.fillStyle = "#009C3B";
    c.fillRect(x, y, w, h);
    c.fillStyle = "#FFDF00";
    c.beginPath();
    c.moveTo(x + w / 2, y + h * 0.14);
    c.lineTo(x + w * 0.9, y + h / 2);
    c.lineTo(x + w / 2, y + h * 0.86);
    c.lineTo(x + w * 0.1, y + h / 2);
    c.closePath();
    c.fill();
    c.fillStyle = "#002776";
    c.beginPath();
    c.arc(x + w / 2, y + h / 2, Math.min(w, h) * 0.21, 0, Math.PI * 2);
    c.fill();
  },
  CA: (c, x, y, w, h) => {
    c.fillStyle = "#FFFFFF";
    c.fillRect(x, y, w, h);
    c.fillStyle = "#D80621";
    c.fillRect(x, y, w * 0.27, h);
    c.fillRect(x + w * 0.73, y, w * 0.27, h);
    c.beginPath();
    c.moveTo(x + w / 2, y + h * 0.24);
    c.lineTo(x + w * 0.62, y + h * 0.52);
    c.lineTo(x + w * 0.38, y + h * 0.52);
    c.closePath();
    c.fill();
  },
  AU: (c, x, y, w, h) => {
    c.fillStyle = "#00247D";
    c.fillRect(x, y, w, h);
    c.strokeStyle = "#FFFFFF";
    c.lineWidth = Math.max(1.5, h * 0.12);
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(x + w * 0.45, y + h * 0.5);
    c.moveTo(x + w * 0.45, y);
    c.lineTo(x, y + h * 0.5);
    c.stroke();
    c.fillStyle = "#FFFFFF";
    c.fillRect(x + w * 0.17, y, w * 0.1, h * 0.5);
    c.fillRect(x, y + h * 0.22, w * 0.45, h * 0.08);
    c.beginPath();
    c.arc(x + w * 0.72, y + h * 0.62, Math.min(w, h) * 0.1, 0, Math.PI * 2);
    c.fill();
  },
  AQ: (c, x, y, w, h) => {
    c.fillStyle = "#3A7BD5";
    c.fillRect(x, y, w, h);
    c.fillStyle = "#FFFFFF";
    c.fillRect(x, y + h * 0.55, w, h * 0.45);
  },
};

/**
 * Draw the flag chip for an ISO code; unknown codes get a neutral globe chip.
 */
function drawFlag(ctx, code, x, y, w, h, r) {
  ctx.save();
  roundRect(ctx, x, y, w, h, r);
  ctx.clip();
  const painter = FLAG_PAINTERS[code];
  if (painter) {
    painter(ctx, x, y, w, h);
  } else {
    ctx.fillStyle = "rgba(255,255,255,0.22)";
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = "rgba(255,255,255,0.8)";
    ctx.lineWidth = 1.4;
    const cx = x + w / 2;
    const cy = y + h / 2;
    const rad = Math.min(w, h) * 0.3;
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.moveTo(cx - rad, cy);
    ctx.lineTo(cx + rad, cy);
    ctx.moveTo(cx, cy - rad);
    ctx.lineTo(cx, cy + rad);
    ctx.stroke();
  }
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = "rgba(255,255,255,0.45)";
  ctx.lineWidth = 1;
  roundRect(ctx, x + 0.5, y + 0.5, w - 1, h - 1, r);
  ctx.stroke();
  ctx.restore();
}

/* ──────────────────────── card sections ──────────────────────── */

function paintAvatar(ctx, theme, img, initial) {
  const { cx, cy, r, ring } = L.avatar;

  /* flat outer ring */
  ctx.save();
  ctx.strokeStyle = theme.avatarRing;
  ctx.lineWidth = ring;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  const ri = r - ring / 2 - 1;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, ri, 0, Math.PI * 2);
  ctx.clip();
  if (img) {
    drawCover(ctx, img, cx - ri, cy - ri, ri * 2, ri * 2, 0.42);
  } else {
    ctx.fillStyle = theme.backdrop[1];
    ctx.fillRect(cx - ri, cy - ri, ri * 2, ri * 2);
    text(ctx, theme, initial, cx, cy + ri * 0.34, {
      weight: 900,
      size: ri * 1.05,
      color: "rgba(255,255,255,0.92)",
      align: "center",
    });
  }
  ctx.restore();
}

function paintIdentity(ctx, theme, data) {
  const code = String(data.flagCode || "").toUpperCase();
  const flagName = FLAG_NAMES[code] || data.flagName || "";

  /* flag pill */
  if (flagName) {
    const { x, y, h, r, flagW, flagH, gap, padL, padR, size } = L.pill;
    ctx.font = `700 ${size}px ${FONT_STACK}`;
    const labelW = ctx.measureText(flagName).width;
    const pillW = padL + flagW + gap + labelW + padR;

    ctx.save();
    roundRect(ctx, x, y, pillW, h, r);
    ctx.fillStyle = theme.pillFill;
    ctx.fill();
    ctx.strokeStyle = theme.pillStroke;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    drawFlag(ctx, code, x + padL, y + (h - flagH) / 2, flagW, flagH, 2.5);
    text(ctx, theme, flagName, x + padL + flagW + gap, y + h / 2 + 1, {
      size,
      color: "rgba(255,255,255,0.93)",
      baseline: "middle",
      shadow: true,
    });
  }

  /* name — auto-shrinks so long nicknames never collide with the id block */
  const fitted = fitText(ctx, data.name || "Unknown", {
    weight: 900,
    family: FONT_STACK,
    size: L.name.size,
    minSize: 22,
    maxWidth: L.name.maxW,
  });
  text(ctx, theme, fitted.text, L.info.x, L.name.y, {
    weight: 900,
    size: fitted.size,
    shadow: true,
  });

  /* race / evolution line */
  const race = fitText(ctx, data.race || "Human", {
    weight: 700,
    family: FONT_STACK,
    size: L.race.size,
    minSize: 12,
    maxWidth: L.race.maxW,
  });
  text(ctx, theme, race.text, L.info.x, L.race.y, {
    weight: 700,
    size: race.size,
    color: "rgba(255,255,255,0.93)",
    shadow: true,
  });

  /* account id + vtag, right aligned */
  if (data.userId !== undefined && data.userId !== null && data.userId !== "") {
    const idFit = fitText(ctx, `#${data.userId}`, {
      weight: 900,
      family: FONT_STACK,
      size: L.id.size,
      minSize: 18,
      maxWidth: L.id.maxW,
    });
    trackedText(ctx, theme, idFit.text, L.id.right, L.id.y, {
      weight: 900,
      size: idFit.size,
      tracking: L.id.track,
      color: "rgba(255,255,255,0.62)",
      shadow: true,
    });
  }
  const vtag = String(data.vtag || "").trim();
  if (vtag) {
    const vFit = fitText(ctx, vtag, {
      weight: 700,
      family: FONT_STACK,
      size: L.vtag.size,
      minSize: 9,
      maxWidth: L.vtag.maxW,
    });
    trackedText(ctx, theme, vFit.text, L.vtag.right, L.vtag.y, {
      weight: 700,
      size: vFit.size,
      tracking: L.vtag.track,
      color: "rgba(255,255,255,0.50)",
      shadow: true,
    });
  }
}

function paintProgress(ctx, theme, data) {
  const { x, y, w, h, r } = L.panel;
  const lx = x + L.panelPad;

  /* flat panel tinted by the background */
  ctx.save();
  roundRect(ctx, x, y, w, h, r);
  ctx.fillStyle = theme.panel;
  ctx.fill();
  ctx.restore();

  /* level label */
  const level = Number(data.level) || 1;
  text(ctx, theme, `Level ${level}`, lx, L.level.y, {
    weight: 900,
    size: L.level.size,
    shadow: true,
  });

  /* exp bar */
  const barW = w - L.panelPad * 2;
  const barY = L.bar.y;
  const ratio = Math.max(
    0,
    Math.min(1, (Number(data.xp) || 0) / (Number(data.requiredExp) || 1)),
  );

  ctx.save();
  roundRect(ctx, lx, barY, barW, L.bar.h, L.bar.r);
  ctx.fillStyle = theme.barTrack;
  ctx.fill();
  ctx.restore();

  const minFill = L.bar.h * 1.8;
  const fillW = Math.max(minFill, barW * ratio);
  ctx.save();
  roundRect(ctx, lx, barY, Math.min(fillW, barW), L.bar.h, L.bar.r);
  ctx.fillStyle = theme.barFill;
  ctx.fill();
  ctx.restore();

  /* exp label */
  const xpText = `${(Number(data.xp) || 0).toLocaleString("en-US")} Experience Points`;
  const xpFit = fitText(ctx, xpText, {
    weight: 900,
    family: FONT_STACK,
    size: L.xp.size,
    minSize: 11,
    maxWidth: barW,
  });
  text(ctx, theme, xpFit.text, lx, L.xp.y, {
    weight: 900,
    size: xpFit.size,
    shadow: true,
  });
}

/**
 * One of the three wide economy cards.
 */
function paintBigCard(ctx, theme, box, opts) {
  const { x, y, w, h, accent } = box;
  const { icon, value } = opts;

  ctx.save();
  roundRect(ctx, x, y, w, h, L.big.r);
  ctx.fillStyle = theme.cardFill;
  ctx.fill();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 3;
  roundRect(ctx, x + 1.5, y + 1.5, w - 3, h - 3, L.big.r - 1.5);
  ctx.stroke();
  ctx.restore();

  /* big faded glyph on the left — the reference's watermark */
  ctx.save();
  ctx.globalAlpha = 0.085;
  icon(ctx, x + w * 0.27, y + h / 2, h * 0.95, "#FFFFFF");
  ctx.restore();

  const fitted = fitText(ctx, value, {
    weight: 900,
    family: FONT_STACK,
    size: String(value).length <= 7 ? L.big.valueSizeMax : L.big.valueSize,
    minSize: 11,
    maxWidth: w - 26,
  });
  text(ctx, theme, fitted.text, x + w / 2, y + h / 2 + 1, {
    weight: 900,
    size: fitted.size,
    color: accent,
    align: "center",
    baseline: "middle",
  });
}

/**
 * One of the four small indicator cards (solid colour tile + value).
 */
function paintMiniCard(ctx, theme, box, opts) {
  const { x, y, w, h, accent } = box;
  const { icon, value } = opts;
  const tileW = L.mini.tile;

  ctx.save();
  roundRect(ctx, x, y, w, h, L.mini.r);
  ctx.fillStyle = theme.cardFillSoft;
  ctx.fill();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();

  /* solid flat tile on the left */
  ctx.save();
  tabRect(ctx, x + 1, y + 1, tileW, h - 2, L.mini.r - 1, "left");
  ctx.clip();
  ctx.fillStyle = accent;
  ctx.fillRect(x + 1, y + 1, tileW, h - 2);
  ctx.restore();

  icon(
    ctx,
    x + 1 + tileW / 2,
    y + h / 2,
    L.mini.icon,
    "rgba(255,255,255,0.80)",
  );

  const areaX = x + tileW + 4;
  const areaW = w - tileW - 10;
  const fitted = fitText(ctx, value, {
    weight: 900,
    family: FONT_STACK,
    size: 17,
    minSize: 11,
    maxWidth: areaW - 8,
  });
  text(ctx, theme, fitted.text, areaX + areaW / 2, y + h / 2 + 1, {
    weight: 900,
    size: fitted.size,
    align: "center",
    baseline: "middle",
  });
}

/** Pocket Change + Trust Factor cards on the left column. */
function paintSideButtons(ctx, theme, data) {
  const { x, w, h1, h2, r, y1, y2, size } = L.button;

  /* Pocket Change — flat translucent card */
  ctx.save();
  roundRect(ctx, x, y1, w, h1, r);
  ctx.fillStyle = theme.pocketFill;
  ctx.fill();
  ctx.strokeStyle = theme.pocketBorder;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
  text(ctx, theme, "Pocket Change", x + w / 2, y1 + h1 / 2 + 1, {
    weight: 700,
    size,
    align: "center",
    baseline: "middle",
    shadow: true,
  });

  /* Trust Factor — dark card; the perimeter is the progress indicator */
  const trust = Math.max(0, Math.min(100, Number(data.trust) || 0)) / 100;
  ctx.save();
  roundRect(ctx, x, y2, w, h2, r);
  ctx.fillStyle = theme.trustFill;
  ctx.fill();
  ctx.restore();
  strokeProgressRect(
    ctx,
    x,
    y2,
    w,
    h2,
    r,
    trust,
    theme.trustBorder,
    theme.trustProgress,
    2.5,
  );
  text(ctx, theme, "Trust Factor", x + w / 2, y2 + h2 / 2 + 1, {
    weight: 700,
    size: L.button.sizeTrust,
    align: "center",
    baseline: "middle",
    shadow: true,
  });
}

/* ─────────────────────────── renderer ─────────────────────────── */

/**
 * @typedef {Object} StatusData
 * @property {string} name
 * @property {number|string} [userId]
 * @property {string} [vtag]
 * @property {string} [race]
 * @property {number} [level]
 * @property {number} [xp]
 * @property {number} [requiredExp]
 * @property {number} [trust]       0..100
 * @property {string|number} [yen]  pre-formatted, e.g. "71.08"
 * @property {string|number} [messages]
 * @property {string|number} [commands]
 * @property {string|number} [achievements]
 * @property {string|number} [reincarnations]
 * @property {string|number} [gachaPulls]
 * @property {string|number} [warns]
 * @property {string} [flagCode]
 * @property {string} [flagName]
 * @property {Buffer} [avatar]
 * @property {Buffer} [background]
 */

/**
 * Render the status card to a PNG buffer.
 *
 * @param {StatusData} data
 * @param {{
 *   scale?: number,
 *   useAvatarAsBanner?: boolean,
 *   keepAccents?: boolean,
 *   theme?: Partial<typeof DEFAULT_THEME>,
 * }} [options]
 * @returns {Promise<Buffer>}
 */
export async function renderStatusCard(data, options = {}) {
  ensureFonts();

  const scale = Math.min(
    4,
    Math.max(0.5, Number(options.scale) || STATUS_CARD_SCALE),
  );
  const useAvatarAsBanner = options.useAvatarAsBanner !== false;

  /* optional images — a failure must never break the card */
  let bgImg = null;
  let avImg = null;
  try {
    if (data?.background) bgImg = await loadImage(data.background);
  } catch {
    bgImg = null;
  }
  try {
    if (data?.avatar) avImg = await loadImage(data.avatar);
  } catch {
    avImg = null;
  }

  /* palette follows the user's own artwork */
  const theme = buildTheme(bgImg, avImg, {
    keepAccents: options.keepAccents,
    theme: options.theme,
  });

  const canvas = createCanvas(Math.round(W * scale), Math.round(H * scale));
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  ctx.textBaseline = "alphabetic";

  roundRect(ctx, L.card.x, L.card.y, L.card.w, L.card.h, L.card.r);
  ctx.save();
  ctx.clip();

  paintBackdrop(ctx, theme, bgImg);
  paintBanner(ctx, theme, bgImg || (useAvatarAsBanner ? avImg : null));

  /* content */
  paintAvatar(
    ctx,
    theme,
    avImg,
    (String(data?.name || "?").trim()[0] || "?").toUpperCase(),
  );
  paintIdentity(ctx, theme, data || {});
  paintProgress(ctx, theme, data || {});
  paintSideButtons(ctx, theme, data || {});

  const statsX = L.panel.x;
  const statsW = L.statsW;
  const bigW = (statsW - L.big.gap * 2) / 3;
  const bigCards = [
    {
      x: statsX,
      y: L.big.y,
      w: bigW,
      h: L.big.h,
      accent: theme.accent.orange,
      icon: iconYen,
      value: `¥ ${data?.yen ?? "0.00"}`,
    },
    {
      x: statsX + bigW + L.big.gap,
      y: L.big.y,
      w: bigW,
      h: L.big.h,
      accent: theme.accent.blue,
      icon: iconMessage,
      value: `${data?.messages ?? 0}`,
    },
    {
      x: statsX + (bigW + L.big.gap) * 2,
      y: L.big.y,
      w: bigW,
      h: L.big.h,
      accent: theme.accent.green,
      icon: iconTerminal,
      value: `${data?.commands ?? 0}`,
    },
  ];
  for (const card of bigCards) paintBigCard(ctx, theme, card, card);

  /* a trailing "x"/"×" already present in the data must not be doubled */
  const withX = (v) => {
    const s = String(v ?? 0).trim();
    return /[x×]$/i.test(s) ? s : `${s}x`;
  };
  const miniW = (statsW - L.mini.gap * 3) / 4;
  const miniCards = [
    {
      accent: theme.accent.orangeDeep,
      icon: iconTrophy,
      value: `${data?.achievements ?? 0}`,
    },
    {
      accent: theme.accent.blueDeep,
      icon: iconRecycle,
      value: withX(data?.reincarnations),
    },
    {
      accent: theme.accent.blueDeep,
      icon: iconTicket,
      value: withX(data?.gachaPulls),
    },
    {
      accent: theme.accent.redDeep,
      icon: iconWarning,
      value: withX(data?.warns),
    },
  ];
  miniCards.forEach((card, i) => {
    paintMiniCard(
      ctx,
      theme,
      {
        x: statsX + (miniW + L.mini.gap) * i,
        y: L.mini.y,
        w: miniW,
        h: L.mini.h,
        accent: card.accent,
      },
      card,
    );
  });

  ctx.restore();

  /* flat light rim around the whole card */
  ctx.save();
  ctx.strokeStyle = theme.rim;
  ctx.lineWidth = 2;
  roundRect(ctx, 1, 1, W - 2, H - 2, L.card.r);
  ctx.stroke();
  ctx.restore();

  /* Suspended accounts are rendered normally, then drained and stamped.
   * The flag is read from `options` *and* from `data`, because callers pass a
   * single merged object (`renderStatusCard({ ...data, suspended })`). */
  const suspended = options.suspended ?? data?.suspended;
  if (suspended) {
    applySuspended(canvas, { note: options.suspendNote ?? data?.suspendNote });
  }

  return canvas.toBuffer("image/png");
}


/**
 * Suspended accounts keep the exact same card, but drained of colour and
 * stamped SUSPENDED across the middle, so it is obvious at a glance in a chat
 * list full of screenshots. The card is rendered normally first and then
 * filtered, which keeps every layout rule in one place.
 *
 * @param {import("@napi-rs/canvas").Canvas} canvas rendered card (already scaled)
 * @param {{note?: string}} [options]
 */
function applySuspended(canvas, options = {}) {
  const ctx = canvas.getContext("2d");
  const { width, height } = canvas;

  /* The caller left `ctx.scale(1.5, 1.5)` active; the overlay works in device
   * pixels, so the transform has to be neutralised first. */
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  /* 1. full desaturation + a soft darkening (luminance, no glow) */
  const frame = ctx.getImageData(0, 0, width, height);
  const px = frame.data;
  for (let i = 0; i < px.length; i += 4) {
    const grey = px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114;
    const value = grey * 0.86;
    px[i] = value;
    px[i + 1] = value;
    px[i + 2] = value;
  }
  ctx.putImageData(frame, 0, 0);
  ctx.save();
  ctx.fillStyle = "rgba(10, 12, 16, 0.26)";
  ctx.fillRect(0, 0, width, height);
  ctx.restore();

  const s = width / W; /* 1.5 by default */

  /* 2. fit the stamp to the card instead of trusting a fixed size */
  const tracking = 10 * s;
  let size = 52 * s;
  const label = "SUSPENDED";
  const measure = (fontSize) => {
    ctx.save();
    ctx.font = `900 ${fontSize}px ${FONT_STACK}`;
    const chars = [...label];
    const total =
      chars.reduce((acc, ch) => acc + ctx.measureText(ch).width, 0) +
      tracking * (chars.length - 1);
    ctx.restore();
    return total;
  };
  const maxWidth = width - 120 * s;
  while (size > 12 * s && measure(size) > maxWidth) size *= 0.96;

  const noteSize = 14 * s;
  const gap = 16 * s;
  const band = size * 1.1 + noteSize + gap * 3;
  const top = (height - band) / 2;

  /* 3. the band — opaque enough that the card behind it reads as "covered",
   * not as text showing through */
  ctx.save();
  ctx.fillStyle = "rgba(8, 9, 12, 0.94)";
  ctx.fillRect(0, top, width, band);

  ctx.strokeStyle = "rgba(255, 255, 255, 0.26)";
  ctx.lineWidth = Math.max(1, 1.4 * s);
  ctx.beginPath();
  ctx.moveTo(0, top);
  ctx.lineTo(width, top);
  ctx.moveTo(0, top + band);
  ctx.lineTo(width, top + band);
  ctx.stroke();

  /* 4. the stamp, optically centred */
  const baseline = top + gap + size * 0.78;
  trackedText(
    ctx,
    { textShadow: "rgba(0,0,0,0.45)" },
    label,
    width / 2,
    baseline,
    {
      weight: 900,
      size,
      align: "center",
      tracking,
      color: "#FFFFFF",
      shadow: true,
    },
  );

  text(
    ctx,
    { textShadow: "rgba(0,0,0,0.45)" },
    options.note || "AKUN DI-SUSPEND",
    width / 2,
    baseline + noteSize + gap * 1.35,
    {
      weight: 700,
      size: noteSize,
      color: "rgba(255,255,255,0.80)",
      align: "center",
    },
  );
  ctx.restore();
  ctx.restore();
}

export default renderStatusCard;
