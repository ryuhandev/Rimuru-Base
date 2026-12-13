/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 *
 * One place where a chat message turns into progression.
 *
 * The handler used to carry this inline, which made it impossible to test and
 * easy to break. Now the handler only asks:
 *
 *   const result = processChatEvent({ userManager, economyManager, jid, text, type });
 *   if (result.levelUp) reply(levelUpMessage(result.name, result.newLevel));
 *
 * Rules implemented here (all covered by scripts/test-progression.mjs):
 *
 *   1. only genuine chat counts — stickers, poll creations, poll *selections*,
 *      reactions, edits and protocol messages are ignored,
 *   2. the same text repeated inside 30 s is ignored,
 *   3. 5+ messages within one second is a spam burst: no rewards, and the
 *      first message of the burst costs trust,
 *   4. a normal message costs nothing and slowly rebuilds trust,
 *   5. every CHAT_PER_DROP counted messages rolls a random drop (yen + exp),
 *      scaled by trust, which may level the user up.
 */

import { CHAT_PER_DROP, isChatType, rollDrop } from "./leveling.js";
import { DELTA, clampTrust, registerMessage } from "./trust.js";
import { isSuspended } from "./moderation.js";

/** text repeated within this window does not count twice. */
export const DUPLICATE_WINDOW = 30_000;

/** jid → { text, at } for the duplicate filter (in memory). */
const LAST_TEXT = new Map();

/** forget the duplicate/spam history (tests, and after a hard reset). */
export function resetProgression() {
  LAST_TEXT.clear();
}

/**
 * @typedef {Object} ChatResult
 * @property {boolean} counted     the message earned progression
 * @property {boolean} spam        message was part of a burst
 * @property {boolean} duplicate   message repeated too soon
 * @property {boolean} ignored     message type is not chat
 * @property {number}  activity    the user's counted-message counter after this call
 * @property {number}  trust       trust after this call
 * @property {number}  yen         yen from this drop (0 when there was none)
 * @property {number}  exp         exp from this drop
 * @property {boolean} levelUp
 * @property {number}  newLevel
 * @property {string}  name        status nickname (for the level-up line)
 */

/**
 * Fold one incoming chat message into the user's progression.
 *
 * @param {{
 *   userManager: import('../manager/user.js').UserManager,
 *   economyManager: import('../manager/economy.js').EconomyManager,
 *   jid: string,
 *   text: string,
 *   type: string,
 *   name?: string,
 *   now?: number,
 *   random?: () => number,
 * }} input
 * @returns {ChatResult}
 */
export function processChatEvent(input) {
  const { userManager, economyManager, jid, text, type } = input;
  const now = input.now ?? Date.now();

  const result = {
    counted: false,
    spam: false,
    duplicate: false,
    ignored: false,
    activity: 0,
    trust: 0,
    yen: 0,
    exp: 0,
    levelUp: false,
    newLevel: 0,
    name: "",
  };

  if (!jid || !text || !isChatType(type)) {
    result.ignored = true;
    return result;
  }

  /* `getUser` without autoRegister: chatting alone must NOT create a database
   * row. An account exists only after it has used a command (`.daily`,
   * `.status`, …), which is what keeps the store free of drive-by numbers. */
  if (!userManager.hasUser(jid)) {
    result.ignored = true;
    return result;
  }
  const user = userManager.getUser(jid);
  if (!user) {
    result.ignored = true;
    return result;
  }

  /* a suspended account earns nothing until the ban is lifted */
  if (isSuspended(user)) {
    result.ignored = true;
    result.trust = clampTrust(user.trust ?? 0);
    return result;
  }

  result.activity = user.stats?.activity || 0;
  result.trust = clampTrust(user.trust ?? 80);
  result.name = input.name || user.name || "player";

  /* ── 1. duplicate text inside the window ── */
  const prev = LAST_TEXT.get(jid);
  const duplicate = prev && prev.text === text && now - prev.at < DUPLICATE_WINDOW;
  if (LAST_TEXT.size > 2000) LAST_TEXT.clear();
  LAST_TEXT.set(jid, { text, at: now });
  if (duplicate) {
    result.duplicate = true;
    return result;
  }

  /* ── 2. spam burst ── */
  const burst = registerMessage(jid, now);
  if (burst.spam) {
    result.spam = true;
    if (burst.penalise) {
      const trust = clampTrust(result.trust - DELTA.penalty);
      const stats = { ...(user.stats || {}) };
      stats.spam_strikes = (stats.spam_strikes || 0) + 1;
      userManager.updateUser(jid, { trust, stats });
      result.trust = trust;
    }
    return result;
  }

  /* ── 3. a counted message: rebuild trust a little ── */
  const stats = { ...(user.stats || {}) };
  const activity = (stats.activity || 0) + 1;
  stats.activity = activity;
  const trust = result.trust < 100 ? clampTrust(result.trust + DELTA.gain) : result.trust;

  userManager.updateUser(jid, { stats, trust });

  result.counted = true;
  result.activity = activity;
  result.trust = trust;

  /* ── 4. every CHAT_PER_DROP messages: roll a drop ── */
  if (activity % CHAT_PER_DROP === 0) {
    const fresh = userManager.getUser(jid);
    const drop = rollDrop({
      trust,
      level: fresh?.level ?? 1,
      random: input.random,
    });

    if (drop.yen > 0) economyManager.addYen(jid, drop.yen);
    const levelRes =
      drop.exp > 0
        ? economyManager.addExp(jid, drop.exp)
        : { levelUp: false, newLevel: fresh?.level ?? 1 };

    result.yen = drop.yen;
    result.exp = drop.exp;
    result.levelUp = Boolean(levelRes.levelUp);
    result.newLevel = levelRes.newLevel;
  }

  return result;
}

export default { processChatEvent, resetProgression, DUPLICATE_WINDOW };
