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
 * MODERATION: roles, capabilities, suspensions
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * `.c` is one command with many sub-commands, so the permission question is
 * not "can this user run `.c`?" but "can this user touch *this* field?". The
 * answer lives here, in one table, instead of in scattered `if (role === ...)`
 * checks:
 *
 *   moderator  ban, unban, trust, register
 *   admin      everything (treated as owner)
 *   owner      everything
 *
 * Keeping the table in a pure module also means `scripts/test-moderation.mjs`
 * can check every cell without a socket.
 */

import { canonicalJid } from "./identity.js";
import { nameToLevel, Role, RoleLevel } from "./roles.js";

/** capabilities a `.c` sub-command may require. */
export const CAPS = Object.freeze({
  BAN: "ban",
  UNBAN: "unban",
  TRUST_ADD: "trust.add",
  TRUST_SET: "trust.set",
  YEN_ADD: "yen.add",
  YEN_SET: "yen.set",
  EXP_ADD: "exp.add",
  EXP_SET: "exp.set",
  LEVEL_SET: "level.set",
  PROMOTE: "promote",
  REGISTER: "register",
  DB: "db",
});

/** what a moderator may do — deliberately not "full access". */
export const MODERATOR_CAPS = Object.freeze([
  CAPS.BAN,
  CAPS.UNBAN,
  CAPS.TRUST_ADD,
  CAPS.TRUST_SET,
  CAPS.REGISTER,
]);

/** admin and owner share the same full set. */
export const FULL_CAPS = Object.freeze(Object.values(CAPS));

/** display names for the role that is actually acting. */
export const ROLE_LABEL = Object.freeze({
  owner: "OWNER",
  admin: "ADMIN",
  moderator: "MODERATOR",
  user: "USER",
});

/**
 * Highest role level held by a user.
 * @param {{roles?: string[]}} [user]
 * @returns {number}
 */
export function levelOf(user) {
  const roles = Array.isArray(user?.roles) ? user.roles : [];
  if (!roles.length) return RoleLevel[Role.BLOCKED];
  return Math.max(...roles.map((r) => nameToLevel(r) ?? 0));
}

/**
 * Who is acting: owner / admin / moderator / user.
 * Superadmin is folded into owner (it is above admin in the role table).
 *
 * @param {import('../manager/user.js').UserManager} userManager
 * @param {string} jid
 * @returns {'owner'|'admin'|'moderator'|'user'}
 */
export function roleOf(userManager, jid) {
  /* a LID must resolve to the same account as its phone-number jid, otherwise
   * the owner looks like a stranger in every LID-addressed group */
  const id = canonicalJid(jid) || jid;
  const user = userManager?.getUser?.(id);
  if (!user) return "user";
  if (userManager.isOwner?.(id)) return "owner";

  const level = levelOf(user);
  if (level >= RoleLevel[Role.SUPERADMIN]) return "owner";
  if (level >= RoleLevel[Role.ADMIN]) return "admin";
  if (level >= RoleLevel[Role.MODERATOR]) return "moderator";
  return "user";
}

/**
 * Capability list for a role.
 * @param {'owner'|'admin'|'moderator'|'user'} role
 * @returns {string[]}
 */
export function capsOf(role) {
  if (role === "owner" || role === "admin") return [...FULL_CAPS];
  if (role === "moderator") return [...MODERATOR_CAPS];
  return [];
}

/**
 * @param {'owner'|'admin'|'moderator'|'user'} role
 * @param {string} cap
 * @returns {boolean}
 */
export function can(role, cap) {
  return capsOf(role).includes(cap);
}

/* ───────────────────────────── input parsing ───────────────────────────── */

const SUFFIX = { k: 1e3, rb: 1e3, m: 1e6, jt: 1e6, b: 1e9 };

/**
 * Parse a numeric argument the way a human types it: `10`, `1.5`, `2k`, `1m`.
 * Rejects anything that is not a finite, non-negative number.
 *
 * @param {string|number} raw
 * @returns {number|null}
 */
export function parseAmount(raw) {
  if (raw === undefined || raw === null) return null;
  const text = String(raw).trim().toLowerCase().replace(/,/g, ".");
  if (!text) return null;

  const match = text.match(/^(-?\d+(?:\.\d+)?)\s*([a-z]*)$/);
  if (!match) return null;

  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;

  const suffix = match[2];
  if (suffix && !(suffix in SUFFIX)) return null;

  const result = suffix ? value * SUFFIX[suffix] : value;
  if (!Number.isFinite(result)) return null;
  return result;
}

const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/**
 * Parse a ban duration: `30m`, `12h`, `7d`, `2w`, `perm`.
 * Returns `null` for permanent, `undefined` when the input is not a duration.
 *
 * @param {string} raw
 * @returns {{ms: number|null, label: string}|undefined}
 */
export function parseDuration(raw) {
  const text = String(raw ?? "").trim().toLowerCase();
  if (!text) return undefined;

  if (["perm", "permanent", "forever", "selamanya", "0"].includes(text)) {
    return { ms: null, label: "permanen" };
  }

  const match = text.match(/^(\d+)\s*([mhdw])$/);
  if (!match) return undefined;

  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return undefined;

  const ms = value * UNIT_MS[match[2]];
  return { ms, label: formatDuration(ms) };
}

/**
 * `604800000` → `7 hari`.
 * @param {number|null} ms permanent when null
 * @returns {string}
 */
export function formatDuration(ms) {
  if (ms === null || ms === undefined) return "permanen";
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))} detik`;

  const days = Math.floor(ms / UNIT_MS.d);
  if (days >= 1) return `${days} hari`;
  const hours = Math.floor(ms / UNIT_MS.h);
  if (hours >= 1) return `${hours} jam`;
  return `${Math.floor(ms / UNIT_MS.m)} menit`;
}

/**
 * Human readable remaining time of a suspension.
 * @param {number|null} until epoch ms, null = permanent
 * @param {number} [now]
 * @returns {string}
 */
export function remainingBan(until, now = Date.now()) {
  if (!until) return "permanen";
  const left = until - now;
  if (left <= 0) return "berakhir";
  return formatDuration(left);
}

/* ───────────────────────────── suspensions ───────────────────────────── */

/**
 * Is this account currently suspended? A timed ban that has run out is *not*.
 * The caller is responsible for clearing the expired flag (see `isSuspended`
 * usage in the handler), so a stale `banned: true` cannot lock someone forever.
 *
 * @param {{banned?: boolean, bannedUntil?: number|null}} [user]
 * @param {number} [now]
 * @returns {boolean}
 */
export function isSuspended(user, now = Date.now()) {
  if (!user?.banned) return false;
  if (!user.bannedUntil) return true;
  return user.bannedUntil > now;
}

/**
 * Ban record to merge into the user document.
 * @param {number|null} ms duration, null = permanent
 * @param {string} [reason]
 * @param {number} [now]
 */
export function banPatch(ms, reason = "", now = Date.now()) {
  return {
    banned: true,
    bannedAt: now,
    bannedUntil: ms === null ? null : now + ms,
    banReason: reason || "",
  };
}

/** unban patch. */
export const UNBAN_PATCH = Object.freeze({
  banned: false,
  bannedUntil: null,
  banReason: "",
});

/**
 * The line a suspended user gets when they try to use a command.
 * @param {{bannedUntil?: number|null, banReason?: string}} user
 * @param {number} [now]
 * @returns {string}
 */
export function suspendText(user, now = Date.now()) {
  const lines = [
    "Akun kamu sedang di-suspend.",
    `Sisa waktu: ${remainingBan(user?.bannedUntil ?? null, now)}`,
  ];
  if (user?.banReason) lines.push(`Alasan: ${user.banReason}`);
  lines.push("Hanya .status yang bisa dipakai.");
  return lines.join("\n");
}

export const PERMISSION_DENIED = "You do not have permission to use this command.";

export default {
  CAPS,
  FULL_CAPS,
  MODERATOR_CAPS,
  PERMISSION_DENIED,
  banPatch,
  can,
  capsOf,
  formatDuration,
  isSuspended,
  levelOf,
  parseAmount,
  parseDuration,
  remainingBan,
  roleOf,
  suspendText,
};
