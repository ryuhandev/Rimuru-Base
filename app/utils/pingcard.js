/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 *
 * `.ping` — latency chart card (Rimu Theme).
 *
 * Composition:
 *
 *   ┌──────────────────────────────────────────────────────────────┐
 *   │   Ping (WS)                                 ──────────────  │
 *   │     R I M U R U   M D                                        │
 *   │                                                              │
 *   │  320 ms ┌───────────────────────────────────────────────┐    │
 *   │         │            ╭─╮  H 320ms                     │    │
 *   │  213 ms │  ●─────────╯ ╰──●                             │    │
 *   │         │            L 2ms  ●                           │    │
 *   │    0 ms └───────────────────────────────────────────────┘    │
 *   │          API              DB            RENDER               │
 *   │  ┌ UPTIME ┐ ┌ MEMORY ┐ ┌ CPU ┐ ┌ RUNTIME ┐ ┌ MESSAGES ┐      │
 *   │                                                              │
 *   │  142 ms  +12 ms (−7.8%)   3 samples • API·DB·RENDER  ● ONLINE │
 *   └──────────────────────────────────────────────────────────────┘
 *
 * Colours, fonts, backdrop and primitives come from `rimutheme.js`
 * (documented in `docs/RIMUTHEME.md`).
 */

import {
  createCardContext,
  drawChartGlyph,
  FONT_STACK,
  fitText,
  glassPanel,
  RIMU_SCALE,
  roundRect,
  shadowedText,
  THEME,
  TONES,
  trackedText,
  WEIGHTS,
} from "./rimutheme.js";

/* ─────────────────────────── geometry ─────────────────────────── */

export const PING_CARD_WIDTH = 1366;
export const PING_CARD_HEIGHT = 1150;
export const PING_CARD_SCALE = RIMU_SCALE;

const PAD_X = 66;
const RIGHT = PING_CARD_WIDTH - PAD_X;

const CHART = { x1: 168, y1: 268, x2: 1240, y2: 800 };
const CARDS_Y = 858;
const CARDS_H = 108;
const CARDS_GAP = 14;

/* ─────────────────────────── header ─────────────────────────── */

function paintHeader(ctx, data) {
  drawChartGlyph(ctx, PAD_X, 62, 56);

  const titleX = PAD_X + 84;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";

  const title = fitText(ctx, data.title, {
    weight: WEIGHTS.black,
    size: 56,
    min: 26,
    maxWidth: 640,
  });
  ctx.font = `${WEIGHTS.black} ${title.font}px ${FONT_STACK}`;
  ctx.fillStyle = THEME.text;
  shadowedText(ctx, title.text, titleX, 116);

  trackedText(ctx, data.subtitle.toUpperCase(), titleX + 4, 158, {
    size: 21,
    weight: WEIGHTS.bold,
    spacing: 7,
    color: "rgba(255, 255, 255, 0.66)",
  });

  /* hairline rule running to the right edge */
  const ruleX = Math.min(RIGHT - 160, Math.max(titleX + title.width + 52, 620));
  const grad = ctx.createLinearGradient(ruleX, 0, RIGHT, 0);
  grad.addColorStop(0, "rgba(255, 255, 255, 0.28)");
  grad.addColorStop(1, "rgba(255, 255, 255, 0.06)");
  ctx.strokeStyle = grad;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(ruleX, 100);
  ctx.lineTo(RIGHT, 100);
  ctx.stroke();
}

/* ─────────────────────────── chart ─────────────────────────── */

/** friendly y-axis step so grid lines land on round numbers */
function niceStep(rawMax, rows) {
  const target = Math.max(1, rawMax) / rows;
  const candidates = [
    1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000,
    15000, 30000, 60000, 120000,
  ];
  for (const c of candidates) if (c >= target) return c;
  const mag = 10 ** Math.floor(Math.log10(target));
  return Math.ceil(target / mag) * mag;
}

function paintChart(ctx, data) {
  const { x1, y1, x2, y2 } = CHART;
  const w = x2 - x1;
  const h = y2 - y1;
  const samples = data.samples;
  const values = samples.map((s) => s.value);
  const rows = 3;

  const rawMax = Math.max(...values, 1);
  const yMax = niceStep(Math.max(rawMax * 1.03, rows * 4), rows) * rows;

  ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
  ctx.lineWidth = 1;
  ctx.strokeRect(x1 + 0.5, y1 + 0.5, w - 1, h - 1);

  /* grid + y labels */
  ctx.save();
  ctx.font = `${WEIGHTS.bold} 23px ${FONT_STACK}`;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (let i = 0; i <= rows; i++) {
    const value = yMax - (yMax / rows) * i;
    const y = y1 + (h / rows) * i;
    if (i > 0) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
      ctx.setLineDash([5, 7]);
      ctx.beginPath();
      ctx.moveTo(x1, y);
      ctx.lineTo(x2, y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.fillStyle = THEME.dim;
    ctx.fillText(data.formatAxis(value), x1 - 22, y);
  }
  ctx.restore();

  /* average line */
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  const avgY = y2 - (avg / yMax) * h;
  ctx.save();
  ctx.strokeStyle = "rgba(227, 166, 60, 0.85)";
  ctx.lineWidth = 2;
  ctx.setLineDash([9, 8]);
  ctx.beginPath();
  ctx.moveTo(x1, avgY);
  ctx.lineTo(x2, avgY);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.font = `${WEIGHTS.bold} 17px ${FONT_STACK}`;
  ctx.fillStyle = "rgba(227, 166, 60, 0.95)";
  ctx.textAlign = "left";
  ctx.textBaseline = "bottom";
  ctx.fillText("AVG", x1 + 10, avgY - 6);
  ctx.restore();

  const pts = samples.map((s, i) => ({
    x:
      samples.length === 1
        ? x1 + w / 2
        : x1 + 34 + ((w - 68) * i) / (samples.length - 1),
    y: y2 - (Math.max(0, s.value) / yMax) * h,
    label: s.label,
    value: s.value,
  }));

  const accent = TONES[data.tone] ?? THEME.good;

  /* area under the line */
  const area = ctx.createLinearGradient(0, y1, 0, y2);
  area.addColorStop(0, `${accent}55`);
  area.addColorStop(1, `${accent}05`);
  ctx.beginPath();
  ctx.moveTo(pts[0].x, y2);
  for (const p of pts) ctx.lineTo(p.x, p.y);
  ctx.lineTo(pts[pts.length - 1].x, y2);
  ctx.closePath();
  ctx.fillStyle = area;
  ctx.fill();

  /* the line */
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    if (i === 0) ctx.moveTo(pts[i].x, pts[i].y);
    else ctx.lineTo(pts[i].x, pts[i].y);
  }
  ctx.strokeStyle = accent;
  ctx.lineWidth = 3.5;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.stroke();

  /* points + highlighted end dot */
  for (let i = 0; i < pts.length; i++) {
    const last = i === pts.length - 1;
    ctx.beginPath();
    ctx.arc(pts[i].x, pts[i].y, last ? 9 : 5, 0, Math.PI * 2);
    ctx.fillStyle = accent;
    ctx.fill();
    if (last) {
      ctx.beginPath();
      ctx.arc(pts[i].x, pts[i].y, 15, 0, Math.PI * 2);
      ctx.strokeStyle = `${accent}66`;
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
  }

  /* H / L tags */
  const badge = (pt, tag, above) => {
    const label = `${tag} ${data.formatValue(pt.value)}`;
    ctx.font = `${WEIGHTS.bold} 22px ${FONT_STACK}`;
    const bw = ctx.measureText(label).width + 26;
    const bh = 40;
    /* keep the tag beside the point when it sits on the frame edge */
    let bx =
      pt.x > x2 - 150
        ? pt.x - bw - 20
        : pt.x < x1 + 150
          ? pt.x + 20
          : pt.x - bw / 2;
    bx = Math.max(x1 + 6, Math.min(x2 - bw - 6, bx));
    let up = above;
    if (up && pt.y - bh - 16 < y1 + 6) up = false;
    if (!up && pt.y + bh + 16 > y2 - 6) up = true;
    const by = Math.max(
      y1 + 6,
      Math.min(y2 - bh - 6, up ? pt.y - bh - 16 : pt.y + 16),
    );

    ctx.fillStyle = THEME.stack;
    roundRect(ctx, bx, by, bw, bh, 7);
    ctx.fill();
    ctx.fillStyle = THEME.text;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, bx + bw / 2, by + bh / 2 + 1);
    return { bx, by, bw, bh };
  };

  const maxIdx = values.indexOf(Math.max(...values));
  const minIdx = values.indexOf(Math.min(...values));
  const flat = Math.max(...values) === Math.min(...values);
  if (pts.length === 1 || flat) {
    badge(pts[pts.length - 1], "•", true);
  } else {
    const hi = badge(pts[maxIdx], "H", true);
    const lo = badge(pts[minIdx], "L", false);
    if (Math.abs(hi.bx - lo.bx) < hi.bw && Math.abs(hi.by - lo.by) < hi.bh) {
      badge(pts[minIdx], "L", true);
    }
  }

  /* x labels */
  ctx.font = `${WEIGHTS.bold} 22px ${FONT_STACK}`;
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = THEME.dim;
  for (let i = 0; i < pts.length; i++) {
    const isFirst = i === 0;
    const isLast = i === pts.length - 1;
    ctx.textAlign = isFirst ? "left" : isLast ? "right" : "center";
    ctx.fillText(pts[i].label, isFirst ? x1 : isLast ? x2 : pts[i].x, y2 + 42);
  }
  ctx.textAlign = "left";
}

/* ─────────────────────────── cards ─────────────────────────── */

function paintCards(ctx, metrics) {
  const count = metrics.length;
  const cardW = (RIGHT - PAD_X - CARDS_GAP * (count - 1)) / count;

  metrics.forEach((m, i) => {
    const x = PAD_X + i * (cardW + CARDS_GAP);
    glassPanel(ctx, {
      x,
      y: CARDS_Y,
      w: cardW,
      h: CARDS_H,
      r: 14,
      accent: m.color ?? THEME.info,
    });

    trackedText(ctx, m.label, x + 22, CARDS_Y + 38, {
      size: 16,
      weight: WEIGHTS.bold,
      spacing: 3.4,
      color: "rgba(255, 255, 255, 0.55)",
    });

    const value = fitText(ctx, m.value, {
      weight: WEIGHTS.black,
      size: 32,
      min: 18,
      maxWidth: cardW - 36,
    });
    ctx.font = `${WEIGHTS.black} ${value.font}px ${FONT_STACK}`;
    ctx.fillStyle = THEME.text;
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    ctx.fillText(value.text, x + 22, CARDS_Y + 84);

    if (m.hint) {
      const hint = fitText(ctx, m.hint, {
        weight: WEIGHTS.bold,
        size: 15,
        min: 11,
        maxWidth: cardW - 36,
      });
      ctx.font = `${WEIGHTS.bold} ${hint.font}px ${FONT_STACK}`;
      ctx.fillStyle = "rgba(255, 255, 255, 0.42)";
      ctx.fillText(hint.text, x + 22, CARDS_Y + 100);
    }
  });
}

/* ─────────────────────────── footer ─────────────────────────── */

function paintFooter(ctx, data) {
  const pillLabel = data.status.label.toUpperCase();
  ctx.font = `${WEIGHTS.bold} 21px ${FONT_STACK}`;
  const labelW = ctx.measureText(pillLabel).width;
  const pillW = Math.max(150, labelW + 62);
  const pillH = 52;
  const pillX = RIGHT - pillW;
  const pillY = 1032;
  const tone = TONES[data.status.tone] ?? THEME.good;

  const big = fitText(ctx, data.value, {
    weight: WEIGHTS.black,
    size: 66,
    min: 34,
    maxWidth: 300,
  });
  ctx.font = `${WEIGHTS.black} ${big.font}px ${FONT_STACK}`;
  const bigW = ctx.measureText(big.text).width;

  const deltaX = PAD_X + bigW + 22;
  const deltaMax = Math.max(120, pillX - 40 - deltaX - 200);
  let deltaLabel = "";
  let deltaFont = 30;
  let deltaW = 0;
  if (data.delta) {
    const delta = fitText(ctx, data.delta, {
      weight: WEIGHTS.black,
      size: 30,
      min: 16,
      maxWidth: Math.min(380, deltaMax),
    });
    deltaLabel = delta.text;
    deltaFont = delta.font;
    ctx.font = `${WEIGHTS.black} ${deltaFont}px ${FONT_STACK}`;
    deltaW = ctx.measureText(deltaLabel).width;
  }

  /* meta sits in whatever room is left before the pill */
  const metaX0 = deltaX + (deltaW ? deltaW + 30 : 0);
  const metaZone = pillX - 30 - metaX0;
  if (data.meta && metaZone > 130) {
    const meta = fitText(ctx, data.meta, {
      weight: WEIGHTS.bold,
      size: 22,
      min: 12,
      maxWidth: metaZone,
    });
    ctx.font = `${WEIGHTS.bold} ${meta.font}px ${FONT_STACK}`;
    ctx.fillStyle = THEME.dim;
    ctx.textAlign = "center";
    ctx.fillText(meta.text, metaX0 + metaZone / 2, 1074);
    ctx.textAlign = "left";
  }

  ctx.font = `${WEIGHTS.black} ${big.font}px ${FONT_STACK}`;
  ctx.fillStyle = THEME.text;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  shadowedText(ctx, big.text, PAD_X, 1082, { blur: 16, offsetY: 4 });

  if (deltaLabel) {
    ctx.font = `${WEIGHTS.black} ${deltaFont}px ${FONT_STACK}`;
    ctx.fillStyle = TONES[data.tone] ?? THEME.good;
    ctx.fillText(deltaLabel, deltaX, 1078);
  }

  /* status pill */
  ctx.fillStyle = `${tone}22`;
  roundRect(ctx, pillX, pillY, pillW, pillH, 10);
  ctx.fill();
  ctx.strokeStyle = `${tone}55`;
  ctx.lineWidth = 1.2;
  roundRect(ctx, pillX + 0.5, pillY + 0.5, pillW - 1, pillH - 1, 10);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(pillX + 24, pillY + pillH / 2, 6, 0, Math.PI * 2);
  ctx.fillStyle = tone;
  ctx.fill();

  ctx.font = `${WEIGHTS.bold} 21px ${FONT_STACK}`;
  ctx.fillStyle = tone;
  ctx.textBaseline = "middle";
  ctx.fillText(pillLabel, pillX + 40, pillY + pillH / 2 + 1);
  ctx.textBaseline = "alphabetic";

  const upd = fitText(ctx, data.updated, {
    weight: WEIGHTS.bold,
    size: 19,
    min: 12,
    maxWidth: pillW + 120,
  });
  ctx.font = `${WEIGHTS.bold} ${upd.font}px ${FONT_STACK}`;
  ctx.fillStyle = THEME.faint;
  ctx.textAlign = "right";
  ctx.fillText(upd.text, RIGHT, 1116);
  ctx.textAlign = "left";
}

/* ─────────────────────────── entry point ─────────────────────────── */

/**
 * @typedef {Object} PingSample
 * @property {string} label  x-axis label
 * @property {number} value  milliseconds
 *
 * @typedef {Object} PingChartData
 * @property {string} [title]
 * @property {string} [subtitle]
 * @property {string} value                       headline value, e.g. "142 ms"
 * @property {string} [delta]                     e.g. "+12 ms (-7.8%)"
 * @property {"good"|"warn"|"bad"} [tone]
 * @property {PingSample[]} samples
 * @property {string} [meta]
 * @property {{label: string, tone?: string}} [status]
 * @property {string} [updated]
 * @property {{label: string, value: string, hint?: string, color?: string}[]} [metrics]
 * @property {(ms: number) => string} [formatValue]
 * @property {(ms: number) => string} [formatAxis]
 *
 * @param {PingChartData} data
 * @param {{scale?: number}} [options]
 * @returns {Promise<Buffer>} PNG
 */
export async function renderPingCard(data, options = {}) {
  const W = PING_CARD_WIDTH;
  const H = PING_CARD_HEIGHT;
  const { canvas, ctx } = createCardContext(W, H, options);

  const fmtAxis =
    data.formatAxis ??
    ((v) => {
      if (v >= 10_000) return `${(v / 1000).toFixed(0)} s`;
      if (v >= 2_000) return `${(v / 1000).toFixed(1)} s`;
      return `${Math.round(v)} ms`;
    });
  const fmtValue = data.formatValue ?? ((v) => `${Math.round(v)} ms`);

  const samples = (Array.isArray(data.samples) ? data.samples : [])
    .filter((s) => s && Number.isFinite(s.value))
    .slice(0, 6);
  const safeSamples = samples.length
    ? samples
    : [
        { label: "API", value: 0 },
        { label: "DB", value: 0 },
        { label: "RENDER", value: 0 },
      ];

  const payload = {
    title: data.title || "Ping",
    subtitle: data.subtitle || "Rimuru MD",
    value: String(data.value ?? "—"),
    delta: data.delta ? String(data.delta) : "",
    tone: data.tone || "good",
    meta: data.meta || "",
    status: {
      label: data.status?.label || "Online",
      tone: data.status?.tone || "good",
    },
    updated: data.updated || "Updated just now",
    samples: safeSamples,
    formatAxis: fmtAxis,
    formatValue: fmtValue,
  };

  paintHeader(ctx, payload);
  paintChart(ctx, payload);
  if (Array.isArray(data.metrics) && data.metrics.length) {
    paintCards(ctx, data.metrics.slice(0, 6));
  }
  paintFooter(ctx, payload);

  return canvas.encode("png");
}

export default renderPingCard;
