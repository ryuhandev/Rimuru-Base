/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 *
 * `.speedtest` — network result card (Rimu Theme, glass variant).
 *
 * Same rimutheme backdrop/typography as `.ping` and `.dash`, but the two
 * headline numbers (download / upload) get their own large glass tiles, with
 * the connection details as label → value rows underneath:
 *
 *   ┌──────────────────────────────────────────────────────────────┐
 *   │ ◔  Speedtest                                  Online         │
 *   │    Rimuru MD · Network Diagnostics           21/10, 13:10    │
 *   │  ┌───────────────────────┐ ┌───────────────────────┐         │
 *   │  │ DOWNLOAD              │ │ UPLOAD                │         │
 *   │  │ 94.21 Mbps            │ │ 41.07 Mbps            │         │
 *   │  │ ▁▁▁▁▁▁▁▁▁▁▁▁▁▁        │ │ ▁▁▁▁▁▁▁▁              │         │
 *   │  └───────────────────────┘ └───────────────────────┘         │
 *   │  ┌────────────────────┐ ┌────────────────────┐ ┌──────────┐  │
 *   │  │ Ping          24ms │ │ ISP       IndiHome │ │ Server   │  │
 *   │  │ Jitter       3.1ms │ │ Location  Jakarta  │ │ Sponsor  │  │
 *   │  └────────────────────┘ └────────────────────┘ └──────────┘  │
 *   └──────────────────────────────────────────────────────────────┘
 */

import {
  createCardContext,
  drawGaugeGlyph,
  FONT_STACK,
  fitText,
  glassPanel,
  RIMU_SCALE,
  roundRect,
  shadowedText,
  THEME,
  TONES,
  toneOfMs,
  trackedText,
  WEIGHTS,
} from "./rimutheme.js";

/* ─────────────────────────── geometry ─────────────────────────── */

export const SPEEDTEST_CARD_WIDTH = 1366;
export const SPEEDTEST_CARD_HEIGHT = 620;
export const SPEEDTEST_CARD_SCALE = RIMU_SCALE;

const PAD = 56;
const RIGHT = SPEEDTEST_CARD_WIDTH - PAD;
const GAP = 18;

const TILE_Y = 158;
const TILE_H = 196;
const ROW_Y = 374;
const ROW_H = 190;

/* ─────────────────────────── header ─────────────────────────── */

function paintHeader(ctx, data) {
  drawGaugeGlyph(ctx, PAD - 4, 46, 52);

  const titleX = PAD + 72;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";

  const title = fitText(ctx, data.title, {
    weight: WEIGHTS.black,
    size: 42,
    min: 24,
    maxWidth: 540,
  });
  ctx.font = `${WEIGHTS.black} ${title.font}px ${FONT_STACK}`;
  ctx.fillStyle = THEME.text;
  shadowedText(ctx, title.text, titleX, 76, { blur: 12, offsetY: 3 });

  const subtitle = fitText(ctx, data.subtitle, {
    weight: WEIGHTS.bold,
    size: 20,
    min: 12,
    maxWidth: 600,
  });
  ctx.font = `${WEIGHTS.bold} ${subtitle.font}px ${FONT_STACK}`;
  ctx.fillStyle = THEME.dim;
  ctx.fillText(subtitle.text, titleX + 2, 106);

  const status = fitText(ctx, data.status.label, {
    weight: WEIGHTS.black,
    size: 26,
    min: 15,
    maxWidth: 320,
  });
  ctx.font = `${WEIGHTS.black} ${status.font}px ${FONT_STACK}`;
  ctx.fillStyle = TONES[data.status.tone] ?? THEME.text;
  ctx.textAlign = "right";
  ctx.fillText(status.text, RIGHT, 74);

  const stamp = fitText(ctx, data.timestamp, {
    weight: WEIGHTS.bold,
    size: 19,
    min: 12,
    maxWidth: 420,
  });
  ctx.font = `${WEIGHTS.bold} ${stamp.font}px ${FONT_STACK}`;
  ctx.fillStyle = THEME.dim;
  ctx.fillText(stamp.text, RIGHT, 102);
  ctx.textAlign = "left";
}

/* ─────────────────────────── headline tiles ─────────────────────────── */

function paintSpeedTile(ctx, box) {
  const { x, y, w, h, label, value, unit, ratio, tone } = box;
  glassPanel(ctx, { x, y, w, h, r: 14, accent: tone });

  trackedText(ctx, label, x + 26, y + 40, {
    size: 17,
    weight: WEIGHTS.bold,
    spacing: 3.6,
    color: "rgba(255, 255, 255, 0.58)",
  });

  /* the number and the unit share the baseline: the unit is the small tail */
  const unitText = unit || "";
  ctx.font = `${WEIGHTS.bold} 26px ${FONT_STACK}`;
  const unitW = unitText ? ctx.measureText(unitText).width + 10 : 0;

  const number = fitText(ctx, value, {
    weight: WEIGHTS.black,
    size: 74,
    min: 34,
    maxWidth: w - 52 - unitW,
  });
  ctx.font = `${WEIGHTS.black} ${number.font}px ${FONT_STACK}`;
  ctx.fillStyle = THEME.text;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  shadowedText(ctx, number.text, x + 26, y + 132, { blur: 16, offsetY: 4 });

  if (unitText) {
    ctx.font = `${WEIGHTS.bold} 26px ${FONT_STACK}`;
    ctx.fillStyle = THEME.dim;
    ctx.fillText(unitText, x + 26 + number.width + 10, y + 132);
  }

  /* relative bar: how this result compares to the best of the two directions */
  const trackX = x + 26;
  const trackW = w - 52;
  const trackY = y + h - 34;
  ctx.fillStyle = THEME.track;
  roundRect(ctx, trackX, trackY, trackW, 8, 4);
  ctx.fill();
  const filled = Math.max(0.02, Math.min(1, Number(ratio) || 0));
  ctx.fillStyle = tone;
  roundRect(ctx, trackX, trackY, trackW * filled, 8, 4);
  ctx.fill();
}

/* ─────────────────────────── detail rows ─────────────────────────── */

function paintRows(ctx, box) {
  const { x, y, w, h, rows } = box;
  glassPanel(ctx, { x, y, w, h });

  const innerTop = y + 16;
  const rowH = (h - 32) / rows.length;

  ctx.save();
  roundRect(ctx, x, y, w, h, THEME.radius);
  ctx.clip();

  rows.forEach((row, i) => {
    const ry = innerTop + i * rowH;
    if (i % 2 === 1) {
      ctx.fillStyle = THEME.band;
      ctx.fillRect(x, ry, w, rowH);
    }
    if (i > 0) {
      ctx.strokeStyle = THEME.hairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, Math.round(ry) + 0.5);
      ctx.lineTo(x + w, Math.round(ry) + 0.5);
      ctx.stroke();
    }

    const cy = ry + rowH / 2;
    const label = fitText(ctx, row.label, {
      weight: WEIGHTS.bold,
      size: 18,
      min: 10,
      maxWidth: w * 0.5,
    });
    ctx.font = `${WEIGHTS.bold} ${label.font}px ${FONT_STACK}`;
    ctx.fillStyle = THEME.label;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(label.text, x + 20, cy + 1);

    const value = fitText(ctx, String(row.value ?? "—"), {
      weight: WEIGHTS.black,
      size: 19,
      min: 10,
      maxWidth: w - 40 - label.width - 18,
    });
    ctx.font = `${WEIGHTS.black} ${value.font}px ${FONT_STACK}`;
    ctx.fillStyle = row.tone ? (TONES[row.tone] ?? THEME.text) : THEME.text;
    ctx.textAlign = "right";
    ctx.fillText(value.text, x + w - 20, cy + 1);
  });

  ctx.restore();
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
}

/* ─────────────────────────── entry point ─────────────────────────── */

/**
 * @typedef {Object} SpeedtestCardData
 * @property {string} [title]
 * @property {string} [subtitle]
 * @property {{label: string, tone?: string}} [status]
 * @property {string} [timestamp]
 * @property {number} download   Mbps
 * @property {number} upload     Mbps
 * @property {number} [ping]     ms
 * @property {number} [jitter]   ms
 * @property {string} [isp]
 * @property {string} [server]
 * @property {string} [location]
 * @property {string} [sponsor]
 * @property {string} [ip]
 * @property {string} [source]   how the numbers were measured
 *
 * @param {SpeedtestCardData} data
 * @param {{scale?: number}} [options]
 * @returns {Promise<Buffer>} PNG
 */
export async function renderSpeedtestCard(data, options = {}) {
  const W = SPEEDTEST_CARD_WIDTH;
  const H = SPEEDTEST_CARD_HEIGHT;
  const { canvas, ctx } = createCardContext(W, H, options);

  const download = Number(data.download) || 0;
  const upload = Number(data.upload) || 0;
  const peak = Math.max(download, upload, 1);
  const ping = Number(data.ping) || 0;

  paintHeader(ctx, {
    title: data.title || "Speedtest",
    subtitle: data.subtitle || "Rimuru MD · Network Diagnostics",
    status: {
      label: data.status?.label || (download > 0 ? "Online" : "Offline"),
      tone: data.status?.tone || (download > 0 ? "good" : "bad"),
    },
    timestamp: data.timestamp || "",
  });

  /* two headline tiles take the full width */
  const tileW = (RIGHT - PAD - GAP) / 2;
  paintSpeedTile(ctx, {
    x: PAD,
    y: TILE_Y,
    w: tileW,
    h: TILE_H,
    label: "DOWNLOAD",
    value: download.toFixed(2),
    unit: "Mbps",
    ratio: download / peak,
    tone: THEME.good,
  });
  paintSpeedTile(ctx, {
    x: PAD + tileW + GAP,
    y: TILE_Y,
    w: tileW,
    h: TILE_H,
    label: "UPLOAD",
    value: upload.toFixed(2),
    unit: "Mbps",
    ratio: upload / peak,
    tone: THEME.info,
  });

  /* three detail panels underneath */
  const colW = (RIGHT - PAD - GAP * 2) / 3;
  const panels = [
    [
      { label: "Ping", value: `${ping.toFixed(1)} ms`, tone: toneOfMs(ping) },
      {
        label: "Jitter",
        value: Number.isFinite(Number(data.jitter))
          ? `${Number(data.jitter).toFixed(1)} ms`
          : "—",
      },
      { label: "Server", value: data.server || "—" },
    ],
    [
      { label: "ISP", value: data.isp || "—" },
      { label: "Location", value: data.location || "—" },
      { label: "Sponsor", value: data.sponsor || "—" },
    ],
    [
      { label: "IP", value: data.ip || "—" },
      { label: "Source", value: data.source || "—" },
      { label: "Measured", value: data.measuredAt || "just now" },
    ],
  ];

  panels.forEach((rows, i) => {
    paintRows(ctx, {
      x: PAD + i * (colW + GAP),
      y: ROW_Y,
      w: colW,
      h: ROW_H,
      rows,
    });
  });

  return canvas.encode("png");
}

export default renderSpeedtestCard;
