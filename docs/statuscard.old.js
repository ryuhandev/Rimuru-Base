/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 *
 * Canvas renderer for the user status / profile card. Recreates the reference
 * layout: blurred full-bleed background, rounded banner, circular masked
 * avatar with thin border, trust-factor perimeter bar, flag pill, name / id /
 * race, level + exp bar, three economy stat boxes (yen / messages / commands)
 * and four small indicators (achievements / reincarnations / gacha / warns).
 */

import { createCanvas, loadImage, GlobalFonts } from "@napi-rs/canvas";

/* Register Lato (UI) + DejaVu Sans Mono (terminal/number accents). */
const FONT_DIR = "/usr/share/fonts/truetype/lato";
try {
  GlobalFonts.registerFromPath(`${FONT_DIR}/Lato-Black.ttf`, "LatoBlack");
  GlobalFonts.registerFromPath(`${FONT_DIR}/Lato-Bold.ttf`, "LatoBold");
  GlobalFonts.registerFromPath(`${FONT_DIR}/Lato-Semibold.ttf`, "LatoSemibold");
  GlobalFonts.registerFromPath(`${FONT_DIR}/Lato-Regular.ttf`, "LatoRegular");
  GlobalFonts.registerFromPath(
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
    "Mono",
  );
} catch {
  /* fonts may already be registered or unavailable; canvas falls back */
}

const W = 910;
const H = 652;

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

/* ───────────────────────── path helpers ───────────────────────── */

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** Draw an image to cover a box (object-fit: cover), centred. */
function drawCover(ctx, img, x, y, w, h) {
  const ir = img.width / img.height;
  const br = w / h;
  let sw;
  let sh;
  let sx;
  let sy;
  if (ir > br) {
    sh = img.height;
    sw = sh * br;
    sx = (img.width - sw) / 2;
    sy = 0;
  } else {
    sw = img.width;
    sh = sw / br;
    sx = 0;
    sy = (img.height - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

/**
 * Stroke a rounded-rect perimeter partially (0..1) — used for the trust bar.
 * Draws the dim full outline first, then the bright fraction from the
 * top-left, clockwise.
 */
function strokeProgressRect(ctx, x, y, w, h, r, progress, dim, bright, lw) {
  /* dim full outline */
  ctx.lineWidth = lw;
  ctx.strokeStyle = dim;
  roundRect(ctx, x, y, w, h, r);
  ctx.stroke();

  if (progress <= 0) return;

  /* sample the perimeter into points, then stroke up to progress */
  const pts = [];
  const seg = (a, b, steps) => {
    for (let i = 0; i <= steps; i++) {
      pts.push([a[0] + (b[0] - a[0]) * (i / steps), a[1] + (b[1] - a[1]) * (i / steps)]);
    }
  };
  const arc = (cx, cy, start, end, steps) => {
    for (let i = 0; i <= steps; i++) {
      const ang = start + (end - start) * (i / steps);
      pts.push([cx + Math.cos(ang) * r, cy + Math.sin(ang) * r]);
    }
  };
  /* clockwise from top-left corner end */
  seg([x + r, y], [x + w - r, y], 20);
  arc(x + w - r, y + r, -Math.PI / 2, 0, 8);
  seg([x + w, y + r], [x + w, y + h - r], 8);
  arc(x + w - r, y + h - r, 0, Math.PI / 2, 8);
  seg([x + w - r, y + h], [x + r, y + h], 20);
  arc(x + r, y + h - r, Math.PI / 2, Math.PI, 8);
  seg([x, y + h - r], [x, y + r], 8);
  arc(x + r, y + r, Math.PI, Math.PI * 1.5, 8);

  const count = Math.max(1, Math.floor(pts.length * Math.min(progress, 1)));
  ctx.strokeStyle = bright;
  ctx.lineWidth = lw;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < count; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.stroke();
  ctx.lineCap = "butt";
}

/* ───────────────────────── vector icons ───────────────────────── */

function iconTrophy(ctx, cx, cy, s, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = s * 0.13;
  ctx.lineJoin = "round";
  /* cup */
  ctx.beginPath();
  ctx.moveTo(cx - s * 0.45, cy - s * 0.55);
  ctx.lineTo(cx + s * 0.45, cy - s * 0.55);
  ctx.lineTo(cx + s * 0.32, cy + s * 0.1);
  ctx.lineTo(cx - s * 0.32, cy + s * 0.1);
  ctx.closePath();
  ctx.stroke();
  /* handles */
  ctx.beginPath();
  ctx.arc(cx - s * 0.45, cy - s * 0.35, s * 0.22, Math.PI * 0.5, Math.PI * 1.5);
  ctx.moveTo(cx + s * 0.45, cy - s * 0.13);
  ctx.arc(cx + s * 0.45, cy - s * 0.35, s * 0.22, Math.PI * 1.5, Math.PI * 0.5);
  ctx.stroke();
  /* stem + base */
  ctx.beginPath();
  ctx.moveTo(cx, cy + s * 0.1);
  ctx.lineTo(cx, cy + s * 0.4);
  ctx.moveTo(cx - s * 0.32, cy + s * 0.55);
  ctx.lineTo(cx + s * 0.32, cy + s * 0.55);
  ctx.stroke();
  ctx.restore();
}

function iconRecycle(ctx, cx, cy, s, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = s * 0.14;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(cx, cy, s * 0.45, -Math.PI * 0.35, Math.PI * 0.95);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, s * 0.45, Math.PI * 1.05, Math.PI * 1.65);
  ctx.stroke();
  /* arrow heads */
  const ah = s * 0.18;
  let a = Math.PI * 0.95;
  let px = cx + Math.cos(a) * s * 0.45;
  let py = cy + Math.sin(a) * s * 0.45;
  ctx.beginPath();
  ctx.moveTo(px, py);
  ctx.lineTo(px - ah, py - ah * 0.3);
  ctx.moveTo(px, py);
  ctx.lineTo(px + ah * 0.2, py - ah);
  ctx.stroke();
  a = Math.PI * 1.65;
  px = cx + Math.cos(a) * s * 0.45;
  py = cy + Math.sin(a) * s * 0.45;
  ctx.beginPath();
  ctx.moveTo(px, py);
  ctx.lineTo(px + ah, py + ah * 0.3);
  ctx.moveTo(px, py);
  ctx.lineTo(px - ah * 0.2, py + ah);
  ctx.stroke();
  ctx.restore();
}

function iconTicket(ctx, cx, cy, s, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = s * 0.12;
  ctx.lineJoin = "round";
  const w = s * 0.95;
  const h = s * 0.62;
  roundRect(ctx, cx - w / 2, cy - h / 2, w, h, s * 0.12);
  ctx.stroke();
  /* perforation notches */
  ctx.beginPath();
  ctx.arc(cx, cy - h / 2, s * 0.1, 0, Math.PI);
  ctx.moveTo(cx + s * 0.1, cy + h / 2);
  ctx.arc(cx, cy + h / 2, s * 0.1, Math.PI, 0);
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.0;
  ctx.stroke();
  ctx.restore();
}

function iconWarning(ctx, cx, cy, s, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = s * 0.12;
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(cx, cy - s * 0.5);
  ctx.lineTo(cx + s * 0.55, cy + s * 0.45);
  ctx.lineTo(cx - s * 0.55, cy + s * 0.45);
  ctx.closePath();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx, cy - s * 0.18);
  ctx.lineTo(cx, cy + s * 0.12);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy + s * 0.3, s * 0.06, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function iconFlag(ctx, cx, cy, s, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = s * 0.14;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(cx - s * 0.35, cy - s * 0.5);
  ctx.lineTo(cx - s * 0.35, cy + s * 0.5);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - s * 0.35, cy - s * 0.45);
  ctx.lineTo(cx + s * 0.4, cy - s * 0.45);
  ctx.lineTo(cx + s * 0.15, cy - s * 0.1);
  ctx.lineTo(cx + s * 0.4, cy + s * 0.2);
  ctx.lineTo(cx - s * 0.35, cy + s * 0.2);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function iconMessage(ctx, cx, cy, s, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = s * 0.16;
  ctx.lineCap = "round";
  for (let i = -1; i <= 1; i++) {
    const len = i === 1 ? s * 0.5 : s * 0.8;
    ctx.beginPath();
    ctx.moveTo(cx - s * 0.4, cy + i * s * 0.32);
    ctx.lineTo(cx - s * 0.4 + len, cy + i * s * 0.32);
    ctx.stroke();
  }
  ctx.restore();
}

/* ───────────────────────── main renderer ───────────────────────── */

/**
 * @typedef {Object} StatusData
 * @property {string} name
 * @property {number|string} userId
 * @property {string} race
 * @property {number} level
 * @property {number} xp
 * @property {number} requiredExp
 * @property {number} trust       0..100
 * @property {string} yen         formatted, e.g. "8.41"
 * @property {number|string} messages
 * @property {number|string} commands
 * @property {number|string} achievements
 * @property {number|string} reincarnations
 * @property {number|string} gachaPulls
 * @property {number|string} warns
 * @property {string} [flagCode]
 * @property {Buffer} [avatar]
 * @property {Buffer} [background]
 */

/**
 * Render the status card to a PNG buffer.
 * @param {StatusData} data
 * @returns {Promise<Buffer>}
 */
export async function renderStatusCard(data) {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");

  /* load optional images (fallback to null) */
  let bgImg = null;
  let avImg = null;
  try {
    if (data.background) bgImg = await loadImage(data.background);
  } catch {}
  try {
    if (data.avatar) avImg = await loadImage(data.avatar);
  } catch {}

  /* ── full-bleed blurred background ── */
  ctx.fillStyle = "#2b2d33";
  ctx.fillRect(0, 0, W, H);
  if (bgImg) {
    ctx.save();
    ctx.filter = "blur(28px)";
    drawCover(ctx, bgImg, -40, -40, W + 80, H + 80);
    ctx.restore();
  } else {
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, "#3a3d44");
    g.addColorStop(1, "#23252a");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }
  /* darken */
  ctx.fillStyle = "rgba(20,22,26,0.45)";
  ctx.fillRect(0, 0, W, H);

  /* ── top banner card (rounded, same image, sharp) ── */
  const bx = 15;
  const by = 15;
  const bw = W - 30;
  const bh = 268;
  ctx.save();
  roundRect(ctx, bx, by, bw, bh, 22);
  ctx.clip();
  if (bgImg) {
    drawCover(ctx, bgImg, bx, by, bw, bh);
  } else {
    const g = ctx.createLinearGradient(bx, by, bx, by + bh);
    g.addColorStop(0, "#4a4d55");
    g.addColorStop(1, "#2c2e34");
    ctx.fillStyle = g;
    ctx.fillRect(bx, by, bw, bh);
  }
  ctx.restore();
  /* subtle banner border */
  ctx.strokeStyle = "rgba(255,255,255,0.10)";
  ctx.lineWidth = 1.5;
  roundRect(ctx, bx, by, bw, bh, 22);
  ctx.stroke();

  /* ── circular avatar with thin border ── */
  const cxAv = 155;
  const cyAv = 372;
  const rAv = 97;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cxAv, cyAv, rAv, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  if (avImg) {
    drawCover(ctx, avImg, cxAv - rAv, cyAv - rAv, rAv * 2, rAv * 2);
  } else {
    const g = ctx.createLinearGradient(cxAv - rAv, cyAv - rAv, cxAv + rAv, cyAv + rAv);
    g.addColorStop(0, "#5b6472");
    g.addColorStop(1, "#3a3f49");
    ctx.fillStyle = g;
    ctx.fillRect(cxAv - rAv, cyAv - rAv, rAv * 2, rAv * 2);
    /* initial */
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.font = "700 80px LatoBlack";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText((data.name || "?")[0].toUpperCase(), cxAv, cyAv + 4);
  }
  ctx.restore();
  ctx.strokeStyle = "rgba(255,255,255,0.92)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(cxAv, cyAv, rAv, 0, Math.PI * 2);
  ctx.stroke();

  /* ── trust factor bar (perimeter progress) ── */
  const tx = 43;
  const ty = 459;
  const tw = 225;
  const th = 33;
  ctx.save();
  roundRect(ctx, tx, ty, tw, th, 9);
  ctx.fillStyle = "rgba(18,24,38,0.78)";
  ctx.fill();
  ctx.restore();
  const trust = Math.max(0, Math.min(100, Number(data.trust) || 0)) / 100;
  strokeProgressRect(
    ctx,
    tx,
    ty,
    tw,
    th,
    9,
    trust,
    "rgba(120,160,200,0.25)",
    "#5fd0e0",
    3,
  );
  ctx.fillStyle = "#dfe7f0";
  ctx.font = "700 17px LatoBold";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("Trust Factor", tx + tw / 2, ty + th / 2 + 1);

  /* ── flag pill ── */
  const flagCode = (data.flagCode || "").toUpperCase();
  const flagName = FLAG_NAMES[flagCode] || data.flagName || "Earth";
  ctx.font = "700 18px LatoBold";
  const fnW = ctx.measureText(flagName).width;
  const pillX = 285;
  const pillY = 305;
  const pillH = 30;
  const pillW = fnW + 56;
  ctx.fillStyle = "rgba(0,0,0,0.42)";
  roundRect(ctx, pillX, pillY, pillW, pillH, 8);
  ctx.fill();
  iconFlag(ctx, pillX + 19, pillY + pillH / 2, 18, "#5fa8e0");
  ctx.fillStyle = "#e9eef5";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(flagName, pillX + 36, pillY + pillH / 2 + 1);

  /* ── name / id / race ── */
  ctx.fillStyle = "#ffffff";
  ctx.font = "900 46px LatoBlack";
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(data.name || "Unknown", 285, 387);

  ctx.fillStyle = "rgba(255,255,255,0.55)";
  ctx.font = "900 40px LatoBlack";
  ctx.textAlign = "right";
  ctx.fillText(`#${data.userId ?? "?"}`, W - 38, 350);

  ctx.fillStyle = "rgba(220,226,235,0.78)";
  ctx.font = "600 22px LatoSemibold";
  ctx.textAlign = "left";
  ctx.fillText(data.race || "Human", 287, 414);

  /* ── level + exp bar ── */
  const lx = 285;
  const lvw = W - 38 - lx;
  /* level segment */
  const lvY = 424;
  const lvH = 36;
  ctx.fillStyle = "rgba(15,20,32,0.62)";
  roundRect(ctx, lx, lvY, lvw, lvH, 9);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = "900 24px LatoBlack";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(`Level ${data.level ?? 1}`, lx + 16, lvY + lvH / 2 + 1);

  /* exp segment with progress fill */
  const exY = 466;
  const exH = 28;
  const ratio = Math.max(
    0,
    Math.min(1, (Number(data.xp) || 0) / (Number(data.requiredExp) || 1)),
  );
  ctx.save();
  roundRect(ctx, lx, exY, lvw, exH, 8);
  ctx.fillStyle = "rgba(15,20,32,0.55)";
  ctx.fill();
  ctx.clip();
  const fillW = Math.max(exH, lvw * ratio);
  const eg = ctx.createLinearGradient(lx, 0, lx + fillW, 0);
  eg.addColorStop(0, "rgba(95,160,224,0.55)");
  eg.addColorStop(1, "rgba(130,190,235,0.75)");
  ctx.fillStyle = eg;
  ctx.fillRect(lx, exY, fillW, exH);
  ctx.restore();
  ctx.fillStyle = "rgba(235,240,247,0.92)";
  ctx.font = "700 16px LatoBold";
  ctx.textAlign = "left";
  ctx.fillText(
    `${(Number(data.xp) || 0).toLocaleString()} Experience Points`,
    lx + 14,
    exY + exH / 2 + 1,
  );

  /* ── three economy stat boxes ── */
  const boxY = 514;
  const boxH = 64;
  const gap = 14;
  const boxW = (lvw - gap * 2) / 3;
  const boxes = [
    {
      x: lx,
      color: "#e8a640",
      fill: "rgba(60,48,26,0.55)",
      value: `¥ ${data.yen}`,
      icon: (g) => {
        ctx.fillStyle = g;
        ctx.font = "900 26px LatoBlack";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("¥", 0, 0);
      },
    },
    {
      x: lx + boxW + gap,
      color: "#4a90d9",
      fill: "rgba(26,42,60,0.55)",
      value: `${data.messages}`,
      icon: () => iconMessage(ctx, 0, 0, 24, "#4a90d9"),
    },
    {
      x: lx + (boxW + gap) * 2,
      color: "#3fb950",
      fill: "rgba(26,54,34,0.5)",
      value: `>_ ${data.commands}`,
      mono: true,
      icon: () => {},
    },
  ];
  for (const b of boxes) {
    ctx.fillStyle = b.fill;
    roundRect(ctx, b.x, boxY, boxW, boxH, 12);
    ctx.fill();
    ctx.strokeStyle = b.color;
    ctx.lineWidth = 2.5;
    roundRect(ctx, b.x, boxY, boxW, boxH, 12);
    ctx.stroke();
    /* icon on left */
    ctx.save();
    ctx.translate(b.x + 34, boxY + boxH / 2);
    b.icon(b.color);
    ctx.restore();
    /* value centred-right */
    ctx.fillStyle = b.color;
    ctx.font = b.mono ? "700 24px Mono" : "900 25px LatoBlack";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(b.value, b.x + boxW / 2 + 18, boxY + boxH / 2 + 1);
  }

  /* ── four small indicator boxes ── */
  const sY = 590;
  const sH = 40;
  const sGap = 12;
  const sW = (lvw - sGap * 3) / 4;
  const small = [
    { color: "#e8a640", fill: "rgba(60,48,26,0.5)", icon: iconTrophy, value: `${data.achievements}` },
    { color: "#4a90d9", fill: "rgba(26,42,60,0.5)", icon: iconRecycle, value: `${data.reincarnations}x` },
    { color: "#3b5bd9", fill: "rgba(28,34,64,0.5)", icon: iconTicket, value: `${data.gachaPulls}x` },
    { color: "#d94a4a", fill: "rgba(60,26,26,0.5)", icon: iconWarning, value: `${data.warns}x` },
  ];
  small.forEach((s, i) => {
    const x = lx + (sW + sGap) * i;
    ctx.fillStyle = s.fill;
    roundRect(ctx, x, sY, sW, sH, 9);
    ctx.fill();
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 2;
    roundRect(ctx, x, sY, sW, sH, 9);
    ctx.stroke();
    s.icon(ctx, x + 24, sY + sH / 2, 20, s.color);
    ctx.fillStyle = "#eef2f7";
    ctx.font = "700 17px LatoBold";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(s.value, x + 24 + (sW - 24) / 2, sY + sH / 2 + 1);
  });

  return canvas.toBuffer("image/png");
}
