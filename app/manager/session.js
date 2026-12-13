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
 * SESSION MANAGER — game / daily / trade sessions
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * These rows used to be read with a bare `JSON.parse`, so a half-written or
 * legacy row made the whole message handler throw — the "internal error" that
 * appeared at random while a session was active. Every read is now guarded and
 * a broken row is removed instead of being retried forever.
 */

import { dbCore } from "../database/core.js";

/** @param {any} value */
function safeParse(value) {
  if (typeof value !== "string" || !value) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export class SessionManager {
  /**
   * @param {string} userId
   * @param {string} type
   * @returns {any|null}
   */
  getSession(userId, type) {
    if (!userId || !type) return null;

    const row = dbCore.get(
      "SELECT data, expires_at FROM sessions WHERE user_id = ? AND type = ?",
      userId,
      type,
    );
    if (!row) return null;

    if (Number(row.expires_at ?? 0) < Date.now()) {
      this.deleteSession(userId, type);
      return null;
    }

    const data = safeParse(row.data);
    if (!data) {
      /* corrupted row: drop it rather than throwing on every message */
      this.deleteSession(userId, type);
      return null;
    }

    return data;
  }

  /**
   * @param {string} userId
   * @returns {any|null}
   */
  getActiveSession(userId) {
    if (!userId) return null;

    const row = dbCore.get(
      "SELECT type, data, expires_at FROM sessions WHERE user_id = ? AND expires_at > ? LIMIT 1",
      userId,
      Date.now(),
    );
    if (!row) return null;

    const data = safeParse(row.data);
    if (!data) {
      this.deleteSession(userId, row.type);
      return null;
    }

    return { type: row.type, ...data };
  }

  /**
   * @param {string} userId
   * @param {string} type
   * @param {any} data
   * @param {number} durationMs
   */
  setSession(userId, type, data, durationMs) {
    if (!userId || !type) return;

    let payload;
    try {
      payload = JSON.stringify(data ?? {});
    } catch {
      return;
    }

    dbCore.run(
      "INSERT OR REPLACE INTO sessions (user_id, type, data, expires_at) VALUES (?, ?, ?, ?)",
      userId,
      type,
      payload,
      Date.now() + Math.max(1000, Number(durationMs) || 0),
    );
  }

  /**
   * @param {string} userId
   * @param {string} type
   */
  deleteSession(userId, type) {
    if (!userId || !type) return;
    dbCore.run("DELETE FROM sessions WHERE user_id = ? AND type = ?", userId, type);
  }

  /** housekeeping: drop rows that can never be read again. */
  pruneExpired() {
    dbCore.run("DELETE FROM sessions WHERE expires_at < ?", Date.now());
  }
}

/**
 * The instance the handler wires into every context (`handler.sessionManager`),
 * used by `.daily`, `.trade` and the self-mode guard.
 */
export const sessionManager = new SessionManager();

export default { SessionManager, sessionManager };
