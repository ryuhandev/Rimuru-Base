/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 *
 * `.z` / `.dash` / `.dashboard` / `.ru` — server statistics **panel** card
 * (app/utils/dashcard.js, Rimu Theme).
 *
 * This is the counterpart of `.ping`: `.ping` draws the latency chart, `.dash`
 * draws the three-column statistics panel. Same theme file, different layout.
 *
 * Measured fields: uptime, RSS/heap, node version, cores, load, platform,
 * API latency (incoming round-trip), response, database read, canvas render,
 * stored messages, peak latency, sample count, command count. The last panel
 * shows the recent latency samples plus the usage bars.
 *
 * The card is sent **without a caption** and nothing is sent afterwards.
 */

import { cpus, loadavg, platform, totalmem } from "node:os";
import { MESSAGES_UPSERT } from "../../app/utils/constants.js";
import { renderDashCard } from "../../app/utils/dashcard.js";
import { Role } from "../../app/utils/roles.js";
import { formatBytes, formatElapse } from "../../app/utils/tools.js";
import { translate } from "../../app/utils/translate.js";

const t = translate({
  en: {
    title: "Statistics",
    subtitle: "Rimuru MD · System Statistics",
    uptime: "Uptime",
    memory: "Memory RSS",
    heap: "Heap Used",
    node: "Node Version",
    cores: "CPU Cores",
    load: "Load 1m",
    platform: "Platform",
    api: "API Latency",
    response: "Response",
    database: "Database",
    render: "Render",
    messages: "Messages Stored",
    peak: "Peak API",
    samples: "Sample Points",
    commands: "Commands",
    cpuUsage: "CPU Usage",
    memUsage: "Memory Usage",
    heapUsage: "Heap Usage",
    push: "Latest Sample",
    online: "Online",
    degraded: "Degraded",
    slow: "Slow",
  },
  id: {
    title: "Statistik",
    subtitle: "Rimuru MD · Statistik Sistem",
    uptime: "Uptime",
    memory: "Memory RSS",
    heap: "Heap Terpakai",
    node: "Versi Node",
    cores: "Core CPU",
    load: "Load 1m",
    platform: "Platform",
    api: "Latensi API",
    response: "Respon",
    database: "Database",
    render: "Render",
    messages: "Pesan Tersimpan",
    peak: "Puncak API",
    samples: "Jumlah Sampel",
    commands: "Perintah",
    cpuUsage: "Pemakaian CPU",
    memUsage: "Pemakaian Memori",
    heapUsage: "Pemakaian Heap",
    push: "Sampel Terakhir",
    online: "Online",
    degraded: "Degraded",
    slow: "Lambat",
  },
});

/** recent API latencies: { value, at }, oldest first — in memory only. */
const HISTORY = [];
const HISTORY_MAX = 48;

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

/** "21/10/2026, 13:10:14 GMT+7" */
function stamp(date = new Date()) {
  const s = date.toLocaleString("en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  let zone = "";
  try {
    zone = new Intl.DateTimeFormat("en-GB", { timeZoneName: "shortOffset" })
      .formatToParts(date)
      .find((p) => p.type === "timeZoneName")?.value;
  } catch {
    zone = "";
  }
  return zone ? `${s} ${zone}` : s;
}

/** @type {import('../../app/manager/plugin.js').Plugin} */
export default {
  cmd: ["z", "dash", "dashboard", "ru"],
  timeout: 120,
  cat: "system",
  tags: ["system"],
  desc: "Server statistics dashboard card.",
  events: [MESSAGES_UPSERT],
  roles: [Role.GUEST],
  exec: async (c) => {
    const perfStart = performance.now();

    const apiLatency = Math.max(0, Date.now() - c.timestamp);
    pushHistory(apiLatency);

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

    let totalCommands = 0;
    try {
      totalCommands = c.handler()?.cmds?.size ?? 0;
    } catch {
      totalCommands = 0;
    }

    const mem = process.memoryUsage();
    const uptime = Math.floor((process.uptime?.() ?? 0) * 1000);
    const loadPct = currentLoadPercent();
    const cores = Math.max(1, cpus()?.length || 1);
    const heapPct = Math.min(
      100,
      (mem.heapUsed / Math.max(1, mem.heapTotal)) * 100,
    );
    const peakApi = HISTORY.length
      ? Math.max(...HISTORY.map((h) => h.value))
      : apiLatency;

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

    /* the note block mirrors the reference's "Latest Update Push" */
    const recent = HISTORY.slice(-5);
    const noteLines = [];
    if (recent.length > 1) {
      noteLines.push(
        `${recent.length} pts • ${clock(recent[0].at)} – ${clock(recent[recent.length - 1].at)}`,
      );
      noteLines.push(`· ${recent.map((s) => s.value).join(" → ")} ms`);
    } else {
      noteLines.push("Only one sample collected so far.");
      noteLines.push("· run .ping or .dash again to fill the history");
    }

    const buildData = (renderMs) => ({
      title: t("title", {}, c),
      subtitle: t("subtitle", {}, c),
      status: { label: statusLabel, tone: statusTone },
      timestamp: stamp(),
      columns: [
        {
          blocks: [
            {
              rows: [
                { label: t("uptime", {}, c), value: formatElapse(uptime, " ") },
                { label: t("memory", {}, c), value: formatBytes(mem.rss) },
                { label: t("heap", {}, c), value: formatBytes(mem.heapUsed) },
                {
                  label: t("node", {}, c),
                  value: `v${process.version.replace(/^v/, "")}`,
                },
              ],
            },
            {
              rows: [
                { label: t("cores", {}, c), value: String(cores) },
                {
                  label: t("load", {}, c),
                  value: (loadavg()?.[0] ?? 0).toFixed(2),
                },
                {
                  label: t("platform", {}, c),
                  value: `${platform()} ${process.arch}`,
                },
              ],
            },
          ],
        },
        {
          blocks: [
            {
              rows: [
                {
                  label: t("api", {}, c),
                  value: `${apiLatency} ms`,
                  tone: toneOf(apiLatency),
                },
                {
                  label: t("response", {}, c),
                  value: `${Math.round(performance.now() - perfStart)} ms`,
                },
                {
                  label: t("database", {}, c),
                  value: `${Math.round(dbLatency)} ms`,
                },
                { label: t("render", {}, c), value: `${renderMs} ms` },
              ],
            },
            {
              rows: [
                {
                  label: t("messages", {}, c),
                  value: totalMessages.toLocaleString("en-US"),
                },
                { label: t("peak", {}, c), value: `${peakApi} ms` },
                { label: t("samples", {}, c), value: String(HISTORY.length) },
                {
                  label: t("commands", {}, c),
                  value: totalCommands.toLocaleString("en-US"),
                },
              ],
            },
          ],
        },
        {
          blocks: [
            {
              type: "bars",
              bars: [
                {
                  label: t("cpuUsage", {}, c),
                  value: loadPct / 100,
                  text: `${loadPct.toFixed(1)}%`,
                  tone: toneOfPct(loadPct),
                },
                {
                  /* process RSS as a share of the machine's real memory */
                  label: t("memUsage", {}, c),
                  value: Math.min(1, mem.rss / Math.max(1, totalmem())),
                  text: formatBytes(mem.rss),
                  tone: "info",
                },
                {
                  label: t("heapUsage", {}, c),
                  value: heapPct / 100,
                  text: `${heapPct.toFixed(0)}%`,
                  tone: toneOfPct(heapPct),
                },
              ],
            },
            { type: "note", title: t("push", {}, c), lines: noteLines },
          ],
        },
      ],
    });

    /* render, then re-render with the measured render time written in */
    const renderStart = performance.now();
    let png = await renderDashCard(buildData(0));
    const renderLatency = Math.round(performance.now() - renderStart);
    png = await renderDashCard(buildData(renderLatency));

    /* ── send: the card only, no caption, nothing afterwards ── */
    return await c.sendMessage(c.chat, { image: png }, { quoted: c.event });
  },
};
