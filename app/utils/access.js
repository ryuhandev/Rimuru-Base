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
 * ACCESS GATE
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Two rules decide whether a message is allowed to do anything at all:
 *
 *   1. **suspension** — a banned account may only run `.status`; it gets no
 *      rewards and no answers to anything else,
 *   2. **group registration** — a group that was never `.c regis`-ed is dead
 *      air: no answer, no rewards, and nobody from it is written to the user
 *      database. `.c` itself always passes, otherwise a group could never be
 *      registered.
 *
 * Staff (owner / admin / moderator) is exempt from rule 2: the owner has to be
 * able to run `.c regis` — and anything else they need — inside a group the bot
 * has just been added to, including a brand-new group that addresses members by
 * LID. Rewards stay off for them in that group until it is registered.
 *
 * The logic lives here (not inline in the handler) so it can be unit tested
 * against a fake context — see `scripts/test-access.mjs`.
 */

import { canonicalJid } from "./identity.js";
import { isSuspended, roleOf, suspendText, UNBAN_PATCH } from "./moderation.js";

/** commands that still work while suspended. */
export const SUSPENDED_ALLOWED = Object.freeze(["status"]);

/** the command that must always pass so a group can be registered. */
export const CONTROL_COMMAND = "c";

/**
 * @typedef {Object} AccessResult
 * @property {boolean} blocked      stop handling this message
 * @property {boolean} allowReward  may earn yen / exp / trust
 * @property {string|null} notice   text to send back (suspension notice)
 */

/**
 * @param {{
 *   userManager: import('../manager/user.js').UserManager,
 *   chatManager: import('../manager/chat.js').ChatManager,
 *   ctx: {senderJid?: string, fromMe?: boolean, isGroup?: boolean, chat?: string,
 *         isCMD?: boolean, cmd?: string},
 *   isMessage?: boolean,
 *   now?: number,
 * }} input
 * @returns {AccessResult}
 */
export function checkAccess(input) {
  const { userManager, chatManager, ctx } = input;
  const now = input.now ?? Date.now();
  const result = { blocked: false, allowReward: true, notice: null };

  /* only live messages from other people are gated */
  if (input.isMessage === false) return result;
  if (!ctx?.senderJid || ctx?.fromMe) return result;

  const cmd = ctx.isCMD ? String(ctx.cmd ?? "").toLowerCase() : "";
  const isCommand = Boolean(ctx.isCMD);
  const isControl = cmd === CONTROL_COMMAND;

  /* ── 1. suspended accounts ── */
  const user = userManager?.getUser?.(ctx.senderJid);
  if (user?.banned) {
    if (isSuspended(user, now)) {
      result.allowReward = false;
      if (SUSPENDED_ALLOWED.includes(cmd)) return result;

      result.blocked = true;
      /* only answer when they actually asked for something; otherwise the
       * suspension notice would spam the group on every chat line */
      result.notice = isCommand ? suspendText(user, now) : null;
      return result;
    }

    /* the timer ran out: lift it quietly on the next message */
    userManager.updateUser(ctx.senderJid, UNBAN_PATCH);
  }

  /* ── 2. the group must be registered ── */
  if (ctx.isGroup && !chatManager?.isRegistered?.(ctx.chat)) {
    result.allowReward = false;

    /* the owner (and the staff they appointed) keeps working here, otherwise a
     * fresh group could never be set up — `.c regis` included */
    const role = roleOf(userManager, canonicalJid(ctx.senderJid) || ctx.senderJid);
    const isStaff = role !== "user";

    if (!isControl && !isStaff) result.blocked = true;
  }

  return result;
}

export default { checkAccess, SUSPENDED_ALLOWED, CONTROL_COMMAND };
