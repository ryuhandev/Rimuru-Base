/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 *
 * Network measurement for `.speedtest`.
 *
 * Why this module exists: the old command shelled out to `speedtest-cli --json`
 * and simply failed with "make sure speedtest-cli is installed" on any host
 * without that binary — which is most of them. Now there are three strategies,
 * in order, and the first one that produces numbers wins:
 *
 *   1. Ookla `speedtest` CLI  (`speedtest --format=json`)   — most accurate
 *   2. Python `speedtest-cli` (`speedtest-cli --json`)
 *   3. built-in measurement against Cloudflare's speed endpoints — no extra
 *      binaries at all, so the command always works
 *
 * Every strategy returns the same shape, and `source` says which one ran so
 * the card can be honest about it.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Cloudflare's public speed endpoints (no API key, no binary). */
const DOWN_URL = "https://speed.cloudflare.com/__down?bytes=";
const UP_URL = "https://speed.cloudflare.com/__up";

const MB = 1024 * 1024;

/**
 * @typedef {Object} SpeedResult
 * @property {number} download  Mbps
 * @property {number} upload    Mbps
 * @property {number} ping      ms
 * @property {number} [jitter]  ms
 * @property {string} [isp]
 * @property {string} [server]
 * @property {string} [location]
 * @property {string} [sponsor]
 * @property {string} [ip]
 * @property {string} source
 */

/** Run a command and parse its JSON stdout. */
async function runJson(command, args = [], timeout = 120_000) {
  const { stdout } = await execFileAsync(command, args, {
    timeout,
    maxBuffer: 8 * MB,
    windowsHide: true,
  });
  return JSON.parse(stdout);
}

/** Strategy 1: Ookla speedtest CLI. */
async function ooklaCli() {
  const json = await runJson("speedtest", [
    "--format=json",
    "--accept-license",
    "--progress=no",
  ]);
  const bandwidth = Number(json.download?.bandwidth ?? 0);
  const upBandwidth = Number(json.upload?.bandwidth ?? 0);
  return {
    /* Ookla reports bytes/second */
    download: (bandwidth * 8) / 1e6,
    upload: (upBandwidth * 8) / 1e6,
    ping: Number(json.ping?.latency ?? 0),
    jitter: Number(json.ping?.jitter ?? 0),
    isp: json.isp,
    server: json.server?.name,
    location: json.server?.location,
    sponsor: json.server?.name,
    ip: json.interface?.externalIp,
    source: "Ookla speedtest",
  };
}

/** Strategy 2: the Python `speedtest-cli` package. */
async function pythonCli() {
  const json = await runJson("speedtest-cli", ["--json"]);
  return {
    download: Number(json.download ?? 0) / 1e6,
    upload: Number(json.upload ?? 0) / 1e6,
    ping: Number(json.ping ?? 0),
    isp: json.client?.isp,
    server: json.server?.name,
    location: [json.server?.name, json.server?.country]
      .filter(Boolean)
      .join(", "),
    sponsor: json.server?.sponsor,
    ip: json.client?.ip,
    source: "speedtest-cli",
  };
}

/** median of a numeric list */
function median(list) {
  if (!list.length) return 0;
  const sorted = [...list].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** timed fetch that returns { ok, ms, ttfb, bytes } without throwing. */
async function probe(url, init = {}, timeout = 30_000) {
  const t0 = performance.now();
  try {
    const res = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeout),
    });
    const ttfb = performance.now() - t0;
    const buf = Buffer.from(await res.arrayBuffer());
    return { ok: res.ok, ms: performance.now() - t0, ttfb, bytes: buf.length };
  } catch {
    return { ok: false, ms: performance.now() - t0, ttfb: NaN, bytes: 0 };
  }
}

/**
 * Best-effort connection metadata (ISP / location / public IP).
 * Tries Cloudflare's meta endpoint, then ipinfo.io. Never throws.
 *
 * @returns {Promise<{ip?: string, isp?: string, location?: string}>}
 */
async function connectionInfo() {
  try {
    const res = await fetch("https://speed.cloudflare.com/meta", {
      signal: AbortSignal.timeout(8_000),
    });
    if (res.ok) {
      const meta = await res.json();
      if (meta.clientIp) {
        return {
          ip: meta.clientIp,
          isp: meta.asOrganization,
          location: [meta.city, meta.country].filter(Boolean).join(", "),
        };
      }
    }
  } catch {
    /* fall through to the next source */
  }

  try {
    const res = await fetch("https://ipinfo.io/json", {
      signal: AbortSignal.timeout(8_000),
    });
    if (res.ok) {
      const info = await res.json();
      return {
        ip: info.ip,
        isp: info.org,
        location: [info.city, info.country].filter(Boolean).join(", "),
      };
    }
  } catch {
    /* metadata is decorative; ignore */
  }

  return {};
}

/** Strategy 3: measure against Cloudflare with the global fetch (no binaries). */
async function builtin() {
  /* latency: five tiny requests, take the median round-trip */
  const pings = [];
  for (let i = 0; i < 5; i++) {
    const p = await probe(`${DOWN_URL}0`, {}, 10_000);
    if (p.ok) pings.push(p.ttfb);
  }
  const ping = Math.round(median(pings));

  /* jitter = median absolute deviation between consecutive samples */
  let jitter = 0;
  if (pings.length > 1) {
    const deltas = pings.slice(1).map((v, i) => Math.abs(v - pings[i]));
    jitter = Number(median(deltas).toFixed(1));
  }

  /* download: 10 MB, speed measured over the whole transfer */
  const dl = await probe(`${DOWN_URL}${10 * MB}`, {}, 30_000);
  const download =
    dl.ok && dl.ms > 0 ? (dl.bytes * 8) / (dl.ms / 1000) / 1e6 : 0;

  /* warm up the connection first: without it the first POST also pays for
   * DNS + TLS and the upload number comes out far too low. */
  await probe(
    UP_URL,
    {
      method: "POST",
      body: Buffer.alloc(256 * 1024, 0x61),
      headers: { "content-type": "application/octet-stream" },
    },
    15_000,
  );

  /* upload: 8 MB posted to the upload endpoint */
  const payload = Buffer.alloc(8 * MB, 0x61);
  const up = await probe(
    UP_URL,
    {
      method: "POST",
      body: payload,
      headers: { "content-type": "application/octet-stream" },
    },
    30_000,
  );
  const upload =
    up.ok && up.ms > 0 ? (payload.length * 8) / (up.ms / 1000) / 1e6 : 0;

  /* best-effort connection info: Cloudflare's meta endpoint first (it is
   * sometimes blocked with a 403), then ipinfo.io as a fallback. Both are
   * optional — the card simply shows "—" when neither answers. */
  const meta = await connectionInfo();

  return {
    download: Number(download.toFixed(2)),
    upload: Number(upload.toFixed(2)),
    ping,
    jitter,
    isp: meta.isp,
    server: "speed.cloudflare.com",
    location: meta.location,
    sponsor: "Cloudflare",
    ip: meta.ip,
    source: "built-in (Cloudflare)",
  };
}

/**
 * Measure the connection with the best strategy available.
 *
 * @param {{prefer?: "cli"|"builtin", timeout?: number}} [options]
 * @returns {Promise<SpeedResult>} never throws; returns zeroed numbers if every
 *   strategy failed, with `source` describing the failure
 */
export async function measureSpeed(options = {}) {
  const strategies =
    options.prefer === "builtin"
      ? [["built-in", builtin]]
      : [
          ["Ookla speedtest", ooklaCli],
          ["speedtest-cli", pythonCli],
          ["built-in", builtin],
        ];

  const errors = [];
  for (const [name, fn] of strategies) {
    try {
      const result = await fn();
      if (Number(result.download) > 0 || Number(result.upload) > 0)
        return result;
      errors.push(`${name}: returned no data`);
    } catch (e) {
      errors.push(`${name}: ${e?.code ?? e?.message ?? e}`);
    }
  }

  return {
    download: 0,
    upload: 0,
    ping: 0,
    jitter: 0,
    isp: undefined,
    server: undefined,
    location: undefined,
    sponsor: undefined,
    ip: undefined,
    source: "unavailable",
    error: errors.join(" | "),
  };
}

export default measureSpeed;
