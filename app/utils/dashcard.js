/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 *
 * `.dash` — statistics panel card (Rimu Theme), used by
 * `.z` / `.dash` / `.dashboard` / `.ru`.
 *
 * Three columns of bordered, translucent panels, every datum a *label → value*
 * row, values right-aligned so digits line up:
 *
 *   ┌──────────────────────────────────────────────────────────────────┐
 *   │ ▤  Statistics                            Online                 │
 *   │    Rimuru MD · System Statistics         21/10/2026, 13:10 GMT+7 │
 *   │                                                                  │
 *   │  ┌────────────────────┐ ┌────────────────────┐ ┌──────────────┐  │
 *   │  │ Uptime        2d 4h│ │ API Latency   142ms│ │ CPU Usage    │  │
 *   │  │ Memory RSS  84.2 MB│ │ Response       96ms│ │ ▁▁▁▁▁▁▁▁▁▁▁▁ │  │
 *   │  │ Heap Used    5.8 MB│ │ Database        4ms│ │ Memory Usage │  │
 *   │  ├────────────────────┤ │ Render        120ms│ │ ▁▁▁▁▁▁▁▁▁▁▁▁ │  │
 *   │  │ CPU Cores        2 │ ├────────────────────┤ ├──────────────┤  │
 *   │  │ Load 1m        0.07│ │ Messages     1,284 │ │ Latest Push  │  │
 *   │  │ Platform   linux   │ │ Peak API      269ms│ │ …wrapped…    │  │
 *   │  └────────────────────┘ └────────────────────┘ └──────────────┘  │
 *   └──────────────────────────────────────────────────────────────────┘
 *
 * Design rules taken from the reference: no chart, no oversized highlight
 * number, the panel itself is the highlight; accents are limited to the usage
 * bars and the status word. Colours/typography come from `rimutheme.js`.
 */

import {
  createCardContext,
  drawListGlyph,
  FONT_STACK,
  fitText,
  glassPanel,
  RIMU_SCALE,
  roundRect,
  shadowedText,
  THEME,
  TONES,
  WEIGHTS,
  wrapText,
} from "./rimutheme.js";

/* ─────────────────────────── geometry ─────────────────────────── */

/** 16:9 design space, matching the reference's landscape proportions. */
export const DASH_CARD_WIDTH = 1366;
export const DASH_CARD_HEIGHT = 768;
export const DASH_CARD_SCALE = RIMU_SCALE;

const PAD = 56;
const RIGHT = DASH_CARD_WIDTH - PAD;
const GRID_TOP = 150;
const GRID_BOTTOM = DASH_CARD_HEIGHT - PAD;
const COLS = 3;
const COL_GAP = 18;
const ROW_H = 44;
const BLOCK_PAD = 18;
const BLOCK_GAP = 14;

/* ─────────────────────────── header ─────────────────────────── */

function paintHeader(ctx, data) {
  drawListGlyph(ctx, PAD, 52, 46);

  const titleX = PAD + 72;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";

  const title = fitText(ctx, data.title, {
    weight: WEIGHTS.black,
    size: 42,
    min: 24,
    maxWidth: 560,
  });
  ctx.font = `${WEIGHTS.black} ${title.font}px ${FONT_STACK}`;
  ctx.fillStyle = THEME.text;
  shadowedText(ctx, title.text, titleX, 76, { blur: 12, offsetY: 3 });

  const subtitle = fitText(ctx, data.subtitle, {
    weight: WEIGHTS.bold,
    size: 20,
    min: 12,
    maxWidth: 620,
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

/* ─────────────────────────── panels ─────────────────────────── */

/** natural (unscaled) height of a block, in design pixels. */
function naturalHeight(block) {
  if (block.type === "bars") return BLOCK_PAD * 2 + block.bars.length * 62;
  if (block.type === "note")
    return BLOCK_PAD * 2 + 44 + (block.lines?.length || 0) * 26;
  return BLOCK_PAD * 2 + (block.rows?.length || 1) * ROW_H;
}

/** how many rows/slots a block lays out — used to grow panels evenly. */
function rowCount(block) {
  if (block.type === "bars") return block.bars?.length || 1;
  if (block.type === "note") return 2;
  return block.rows?.length || 1;
}

/**
 * Distribute the column height between blocks. Panels stretch to fill the
 * column like the reference, but growth per row is capped so a two-row panel
 * never becomes two 250px stripes; with little content the blocks stay near
 * their natural height and sit at the top instead of being inflated.
 */
function layoutColumn(blocks, top, bottom) {
  const MAX_ROW_GROWTH = 24;

  const gap = BLOCK_GAP * (blocks.length - 1);
  const natural = blocks.map(naturalHeight);
  const sum = natural.reduce((a, b) => a + b, 0);
  const extra = bottom - top - gap - sum;

  let heights = natural;
  if (extra > 0 && sum > 0) {
    const rows = blocks.map(rowCount);
    const totalRows = rows.reduce((a, b) => a + b, 0);
    const perRow = Math.min(MAX_ROW_GROWTH, extra / totalRows);
    heights = natural.map((h, i) => h + perRow * rows[i]);
  } else if (extra < 0 && sum > 0) {
    heights = natural.map((h) => h + (extra * h) / sum);
  }

  let y = top;
  return blocks.map((block, i) => {
    const box = { ...block, x: 0, y, w: 0, h: heights[i] };
    y += heights[i] + BLOCK_GAP;
    return box;
  });
}

/** label → value rows with hairline separators and a light alternating band. */
function paintRows(ctx, box) {
  const { x, y, w, h, rows } = box;
  glassPanel(ctx, { x, y, w, h });

  const innerTop = y + BLOCK_PAD;
  const rowH = (h - BLOCK_PAD * 2) / rows.length;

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
      size: 21,
      min: 11,
      maxWidth: w * 0.52,
    });
    ctx.font = `${WEIGHTS.bold} ${label.font}px ${FONT_STACK}`;
    ctx.fillStyle = THEME.label;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(label.text, x + 20, cy + 1);

    const value = fitText(ctx, String(row.value ?? "—"), {
      weight: WEIGHTS.black,
      size: 21,
      min: 11,
      maxWidth: w - 40 - label.width - 24,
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

/** label + thin usage bar, like the reference's CPU / Memory / Disk block. */
function paintBars(ctx, box) {
  const { x, y, w, h, bars } = box;
  glassPanel(ctx, { x, y, w, h });

  const slot = (h - BLOCK_PAD * 2) / bars.length;
  bars.forEach((bar, i) => {
    const top = y + BLOCK_PAD + i * slot;
    const pct = Math.max(0, Math.min(1, Number(bar.value) || 0));

    const label = fitText(ctx, bar.label, {
      weight: WEIGHTS.bold,
      size: 19,
      min: 11,
      maxWidth: w - 40 - 70,
    });
    ctx.font = `${WEIGHTS.bold} ${label.font}px ${FONT_STACK}`;
    ctx.fillStyle = THEME.label;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(label.text, x + 20, top + 14);

    const tone = TONES[bar.tone] ?? THEME.info;
    const pctLabel = fitText(ctx, bar.text ?? `${Math.round(pct * 100)}%`, {
      weight: WEIGHTS.black,
      size: 18,
      min: 10,
      maxWidth: 66,
    });
    ctx.font = `${WEIGHTS.black} ${pctLabel.font}px ${FONT_STACK}`;
    ctx.fillStyle = THEME.text;
    ctx.textAlign = "right";
    ctx.fillText(pctLabel.text, x + w - 20, top + 14);

    const bx = x + 20;
    const bw = w - 40;
    const by = top + 33;
    ctx.fillStyle = THEME.track;
    roundRect(ctx, bx, by, bw, 7, 3.5);
    ctx.fill();
    if (pct > 0) {
      ctx.fillStyle = tone;
      roundRect(ctx, bx, by, Math.max(6, bw * pct), 7, 3.5);
      ctx.fill();
    }
  });

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
}

/** centred title + wrapped note, like "Latest Update Push". */
function paintNote(ctx, box) {
  const { x, y, w, h, title, lines } = box;
  glassPanel(ctx, { x, y, w, h });

  const innerW = w - 40;
  let cy = y + BLOCK_PAD + 16;

  if (title) {
    const t = fitText(ctx, title, {
      weight: WEIGHTS.black,
      size: 20,
      min: 12,
      maxWidth: innerW,
    });
    ctx.font = `${WEIGHTS.black} ${t.font}px ${FONT_STACK}`;
    ctx.fillStyle = THEME.text;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(t.text, x + w / 2, cy);
    ctx.textAlign = "left";
    cy += 30;
  }

  const lineH = 26;
  const maxLines = Math.max(1, Math.floor((y + h - BLOCK_PAD - cy) / lineH));
  ctx.font = `${WEIGHTS.bold} 17px ${FONT_STACK}`;
  ctx.fillStyle = THEME.dim;
  ctx.textBaseline = "middle";

  /* lines starting with "·" continue the previous paragraph */
  const paragraphs = [];
  for (const entry of lines ?? []) {
    if (entry.startsWith("·") && paragraphs.length)
      paragraphs[paragraphs.length - 1] += ` ${entry}`;
    else paragraphs.push(entry);
  }

  let drawn = 0;
  for (const entry of paragraphs) {
    if (drawn >= maxLines) break;
    const wrapped = wrapText(ctx, entry, innerW, maxLines - drawn);
    ctx.fillStyle = THEME.dim;
    for (const line of wrapped) {
      ctx.font = `${WEIGHTS.bold} 17px ${FONT_STACK}`;
      ctx.fillText(line, x + 20, cy + 12);
      cy += lineH;
      drawn++;
      if (drawn >= maxLines) break;
    }
  }

  ctx.textBaseline = "alphabetic";
}

/* ─────────────────────────── entry point ─────────────────────────── */

/**
 * @typedef {Object} DashRow
 * @property {string} label
 * @property {string|number} value
 * @property {"good"|"warn"|"bad"|"info"} [tone]
 *
 * @typedef {Object} DashBlock
 * @property {"rows"|"bars"|"note"} [type]
 * @property {DashRow[]} [rows]
 * @property {{label: string, value: number, text?: string, tone?: string}[]} [bars]
 * @property {string} [title]
 * @property {string[]} [lines]
 *
 * @typedef {Object} DashCardData
 * @property {string} [title]
 * @property {string} [subtitle]
 * @property {{label: string, tone?: string}} [status]
 * @property {string} [timestamp]
 * @property {{blocks: DashBlock[]}[]} columns  three columns, left to right
 *
 * @param {DashCardData} data
 * @param {{scale?: number}} [options]
 * @returns {Promise<Buffer>} PNG
 */
export async function renderDashCard(data, options = {}) {
  const W = DASH_CARD_WIDTH;
  const H = DASH_CARD_HEIGHT;
  const { canvas, ctx } = createCardContext(W, H, options);

  const columns = Array.from(
    { length: COLS },
    (_, i) => data.columns?.[i] ?? { blocks: [] },
  );

  paintHeader(ctx, {
    title: data.title || "Statistics",
    subtitle: data.subtitle || "Rimuru MD · System Statistics",
    status: {
      label: data.status?.label || "Online",
      tone: data.status?.tone || "good",
    },
    timestamp: data.timestamp || "",
  });

  const colW = (RIGHT - PAD - COL_GAP * (COLS - 1)) / COLS;

  columns.forEach((column, ci) => {
    const x = PAD + ci * (colW + COL_GAP);
    const blocks = (column.blocks ?? []).filter(
      (b) => b && (b.rows?.length || b.bars?.length || b.lines?.length),
    );
    if (!blocks.length) return;

    for (const box of layoutColumn(blocks, GRID_TOP, GRID_BOTTOM)) {
      const framed = { ...box, x, w: colW };
      if (framed.type === "bars") paintBars(ctx, framed);
      else if (framed.type === "note") paintNote(ctx, framed);
      else paintRows(ctx, framed);
    }
  });

  return canvas.encode("png");
}

export default renderDashCard;
