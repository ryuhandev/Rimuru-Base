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
 * TRUST FACTOR
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Trust is a 0-100 score that measures *how* a user chats, not how much:
 *
 *   normal message        +0.08   (slow climb, capped at 100)
 *   spam burst detected   −6      (5+ messages inside one second)
 *   spam keeps going      −6 each further burst, with a short cooldown so a
 *                                 single burst cannot be punished twice
 *
 * Below {@link GATE} (40) the fun features are locked: gacha, status, `.rein`,
 * `.pay` and friends are refused, and only daily-style commands stay usable.
 * The score recovers by simply chatting normally again, so the way out is
 * always "behave", never "wait for a timer".
 *
 * Spam detection state lives in memory (a Map of timestamp arrays) because it
 * only needs to survive a burst, not a restart.
 */

/** below this score every gated feature is refused. */
export const GATE = 40;

/** messages inside {@link BURST_WINDOW} that count as a burst. */
export const BURST_COUNT = 5;
export const BURST_WINDOW = 1000;

export const DELTA = {
  /** trust gained per counted (non-spam) message */
  gain: 0.08,
  /** trust lost per spam burst */
  penalty: 6,
};

export const START = 80;

/** commands that always work, even below the gate. */
export const ALLOWED_COMMANDS = new Set([
  "daily",
  /* .status must stay reachable: a suspended or gated account uses it to see
   * what happened to it (and the SUSPENDED card lives behind it) */
  "status",
  "ping",
  "dash",
  "dashboard",
  "z",
  "ru",
  "menu",
  "help",
  "lang",
  "trust",
]);

/** categories that are never gated (information/system only). */
export const ALLOWED_CATEGORIES = new Set(["system", "meta", "info", "owner"]);

/** jid array of message timestamps (ms), newest last */
const BURSTS = new Map();
/** jid last time a penalty was applied, so one burst is punished once */
const LAST_PENALTY = new Map();

/** keep the maps from growing without bound on a busy bot. */
function sweep(now) {
  if (BURSTS.size < 5000) return;
  for (const [jid, times] of BURSTS) {
    if (!times.length || now - times[times.length - 1] > 60_000) BURSTS.delete(jid);
  }
  if (LAST_PENALTY.size > 5000) {
    for (const [jid, at] of LAST_PENALTY) {
      if (now - at > 60_000) LAST_PENALTY.delete(jid);
    }
  }
}

/**
 * Register an incoming message and report whether it is part of a spam burst.
 *
 * @param {string} jid
 * @param {number} [now]
 * @returns {{spam: boolean, count: number, penalise: boolean}}
 *   `spam` is true for every message of a burst, `penalise` is true only once
 *   per burst (so trust is not drained five times for one burst).
 */
export function registerMessage(jid, now = Date.now()) {
  if (!jid) return { spam: false, count: 0, penalise: false };
  sweep(now);

  const times = (BURSTS.get(jid) ?? []).filter((t) => now - t <= BURST_WINDOW);
  times.push(now);
  BURSTS.set(jid, times);

  const spam = times.length >= BURST_COUNT;
  if (!spam) return { spam: false, count: times.length, penalise: false };

  const last = LAST_PENALTY.get(jid) ?? 0;
  const penalise = now - last > BURST_WINDOW;
  if (penalise) LAST_PENALTY.set(jid, now);

  return { spam: true, count: times.length, penalise };
}

/** forget a user's burst history (used by tests and after a penalty). */
export function resetBursts(jid) {
  if (jid) BURSTS.delete(jid);
  else BURSTS.clear();
  LAST_PENALTY.clear();
}

/**
 * Clamp a trust value to the valid range.
 * @param {number} value
 * @returns {number}
 */
export function clampTrust(value) {
  return Math.max(0, Math.min(100, Math.round(Number(value || 0) * 100) / 100));
}

/**
 * @param {{trust?: number}} user
 * @returns {boolean} true when the user is below the gate
 */
export function isGated(user) {
  return clampTrust(user?.trust ?? START) < GATE;
}

/**
 * Whether a command may run for this user.
 *
 * Owners are never gated (they need to be able to fix things), daily-style
 * commands are always allowed, and everything else waits for trust recovery.
 *
 * @param {{trust?: number}} user
 * @param {{cmd?: string, cat?: string, isOwner?: boolean}} info
 * @returns {{allowed: boolean, trust: number, reason?: string}}
 */
export function allowCommand(user, info = {}) {
  const trust = clampTrust(user?.trust ?? START);
  if (info.isOwner) return { allowed: true, trust };
  /* staff must always be able to reach `.c`, even with a wrecked trust factor */
  if (info.isStaff) return { allowed: true, trust };
  if (info.cmd && ALLOWED_COMMANDS.has(String(info.cmd).toLowerCase())) {
    return { allowed: true, trust };
  }
  if (info.cat && ALLOWED_CATEGORIES.has(String(info.cat).toLowerCase())) {
    return { allowed: true, trust };
  }
  if (trust >= GATE) return { allowed: true, trust };
  return { allowed: false, trust, reason: "trust-gate" };
}

/**
 * The refusal message shown when a gated feature is used.
 * @param {number} trust
 * @param {number} [gate]
 * @returns {string}
 */
export function gateMessage(trust, gate = GATE) {
  return [
    `Trust factor kamu ${trust.toFixed(1)}%, di bawah batas ${gate}%.`,
    "Fitur ini terkunci sementara. Yang masih bisa dipakai: .daily, .status, .ping, .dash, .menu.",
    "Cara memulihkan: ngobrol normal tanpa spam. Setiap pesan wajar menambah trust.",
  ].join("\n");
}

/** trust short label used by`.status`/`.trust`. */
export function trustLabel(trust) {
  const t = clampTrust(trust);
  if (t >= 90) return "Sangat dipercaya";
  if (t >= 70) return "Dipercaya";
  if (t >= GATE) return "Cukup";
  if (t >= 20) return "Rendah";
  return "Kritis";
}

export default {
  GATE,
  BURST_COUNT,
  BURST_WINDOW,
  DELTA,
  START,
  ALLOWED_COMMANDS,
  ALLOWED_CATEGORIES,
  registerMessage,
  resetBursts,
  clampTrust,
  isGated,
  allowCommand,
  gateMessage,
  trustLabel,
};
