/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 *
 * `.ping` — latency **chart** card (app/utils/pingcard.js, Rimu Theme).
 * The statistics panel lives in `.dash` (app/utils/dashcard.js); both import
 * the same theme file so they look like one product.
 *
 * Everything shown is measured: API latency is the round-trip of the incoming
 * message, DB is a read on the message store, render is this canvas. The chart
 * plots the recent API latency history (in memory, no schema change); with
 * less than two points it plots the measured components instead.
 *
 * The card is sent **without a caption** and nothing is sent afterwards.
 */

import { cpus, loadavg, platform } from "node:os";
import { MESSAGES_UPSERT } from "../../app/utils/constants.js";
import { renderPingCard } from "../../app/utils/pingcard.js";
import { Role } from "../../app/utils/roles.js";
import { formatBytes, formatElapse } from "../../app/utils/tools.js";
import { translate } from "../../app/utils/translate.js";

const t = translate({
  en: {
    title: "Ping (WS)",
    subtitle: "Rimuru MD",
    online: "Online",
    degraded: "Degraded",
    slow: "Slow",
  },
  id: {
    title: "Ping (WS)",
    subtitle: "Rimuru MD",
    online: "Online",
    degraded: "Degraded",
    slow: "Lambat",
  },
});

/** recent API latencies: { value, at }, oldest first — in memory only. */
const HISTORY = [];
const HISTORY_MAX = 24;
const CHART_POINTS = 6;

function pushHistory(value) {
  HISTORY.push({ value: Math.max(0, Math.round(value)), at: Date.now() });
  while (HISTORY.length > HISTORY_MAX) HISTORY.shift();
}

function currentLoadPercent() {
  try {
    const cores = Math.max(1, cpus()?.length || 1);
    return Math.min(100, ((loadavg()?.[0] ?? 0) / cores) * 100);
  } catch {
    return 0;
  }
}

function toneOf(ms) {
  if (ms < 250) return "good";
  if (ms < 800) return "warn";
  return "bad";
}

function toneOfPct(pct) {
  if (pct < 60) return "good";
  if (pct < 85) return "warn";
  return "bad";
}

function signed(ms) {
  const sign = ms >= 0 ? "+" : "−";
  return `${sign}${Math.abs(ms).toLocaleString("en-US")} ms`;
}

async function timed(fn) {
  const t0 = performance.now();
  try {
    await fn();
  } catch {
    /* a failing probe must never break the card */
  }
  return Math.max(0, performance.now() - t0);
}

const clock = (ms) =>
  new Date(ms).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

/** @type {import('../../app/manager/plugin.js').Plugin} */
export default {
  cmd: ["ping"],
  timeout: 120,
  cat: "system",
  tags: ["system"],
  desc: "Ping the bot and get a latency chart card.",
  events: [MESSAGES_UPSERT],
  roles: [Role.GUEST],
  exec: async (c) => {
    /* ── API latency: incoming message timestamp → now ── */
    const apiLatency = Math.max(0, Date.now() - c.timestamp);
    pushHistory(apiLatency);

    /* ── DB latency: one read on the message store ── */
    const store = c.handler()?.msgStore;
    const dbLatency = store
      ? await timed(async () => {
          await store.waitReady?.();
          if (typeof store.keys === "function") store.keys();
        })
      : 0;

    let totalMessages = 0;
    try {
      totalMessages =
        typeof store?.keys === "function" ? store.keys().length : 0;
    } catch {
      totalMessages = 0;
    }

    const mem = process.memoryUsage();
    const uptime = Math.floor((process.uptime?.() ?? 0) * 1000);
    const loadPct = currentLoadPercent();
    const cores = Math.max(1, cpus()?.length || 1);
    const load1 = loadavg()?.[0] ?? 0;

    /* ── chart data ── */
    const recent = HISTORY.slice(-CHART_POINTS);
    const usingHistory = recent.length >= 2;
    const samples = usingHistory
      ? recent.map((s) => ({ label: clock(s.at), value: s.value }))
      : [
          { label: "API", value: apiLatency },
          { label: "DB", value: Math.round(dbLatency) },
          { label: "RENDER", value: 0 },
        ];
    const meta = usingHistory
      ? `${recent.length} pts • ${clock(recent[0].at)} – ${clock(recent[recent.length - 1].at)}`
      : `${recent.length} pts • API · DB · RENDER`;

    const prev =
      HISTORY.length > 1 ? HISTORY[HISTORY.length - 2].value : apiLatency;
    const deltaMs = apiLatency - prev;
    const deltaPct = prev > 0 ? (deltaMs / prev) * 100 : 0;

    const statusTone =
      apiLatency >= 800 || loadPct >= 85
        ? "bad"
        : apiLatency >= 250 || loadPct >= 60
          ? "warn"
          : "good";
    const statusLabel =
      statusTone === "bad"
        ? t("degraded", {}, c)
        : statusTone === "warn"
          ? t("slow", {}, c)
          : t("online", {}, c);

    const buildData = (renderMs) => ({
      title: t("title", {}, c),
      subtitle: t("subtitle", {}, c),
      value: `${apiLatency.toLocaleString("en-US")} ms`,
      delta: `${signed(deltaMs)} (${deltaMs >= 0 ? "+" : "−"}${Math.abs(deltaPct).toFixed(1)}%)`,
      tone: toneOf(apiLatency),
      samples: usingHistory ? samples : samples.map((s) => ({ ...s })),
      meta,
      status: { label: statusLabel, tone: statusTone },
      updated: `Updated ${clock(Date.now())}`,
      metrics: [
        {
          label: "UPTIME",
          value: formatElapse(uptime, " ").replace(/\s+/g, " ").trim(),
          hint: `${platform()} (${process.arch})`,
          color: "#63B8FF",
        },
        {
          label: "MEMORY",
          value: formatBytes(mem.rss),
          hint: `heap ${formatBytes(mem.heapUsed)}`,
          color: "#63B8FF",
        },
        {
          label: "CPU",
          value: `${loadPct.toFixed(1)}%`,
          hint: `${load1.toFixed(2)} load / ${cores} core`,
          color: toneOfPct(loadPct) === "bad" ? "#F0606F" : "#63B8FF",
        },
        {
          label: "RUNTIME",
          value: `Node ${process.version.replace(/^v/, "")}`,
          hint: `${process.arch} • ${renderMs} ms render`,
          color: "#63B8FF",
        },
        {
          label: "MESSAGES",
          value: totalMessages.toLocaleString("en-US"),
          hint: "stored",
          color: "#63B8FF",
        },
      ],
    });

    /* ── render, then re-render with the measured render time baked in ── */
    const firstData = buildData(0);
    const renderStart = performance.now();
    let png = await renderPingCard(firstData);
    const renderLatency = Math.round(performance.now() - renderStart);

    const finalData = buildData(renderLatency);
    if (!usingHistory) finalData.samples[2].value = renderLatency;
    png = await renderPingCard(finalData);

    /* ── send: the card only, no caption, nothing afterwards ── */
    return await c.sendMessage(c.chat, { image: png }, { quoted: c.event });
  },
};
