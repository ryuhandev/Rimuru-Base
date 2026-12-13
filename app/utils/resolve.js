/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 *
 * Resolve "who is the user talking about" for `.whois`, `.pay`, `.status` and
 * friends. WhatsApp gives four different identifiers for the same person and
 * every command used to parse them on its own (which is how `.whois 2` ended
 * up calling `.toLowerCase()` on a number and crashing).
 *
 * One resolver, one order:
 *
 *   1. the message being replied to
 *   2. @mentions in the message
 * 3. a numeric token the account's public ID (`#2`), then a phone number
 * 4. a vtag (case-insensitive) the account that owns it
 *   5. a display name (exact, case-insensitive) as a last resort
 */

import { jidNormalizedUser, S_WHATSAPP_NET } from "baileys";
import { canonicalJid, normalizeJid, userPart } from "./identity.js";

/**
 * A real WhatsApp number in international form is at least 11 digits
 * (62 + 8xx + 7). Anything shorter is a fragment and must not be prefix-matched
 * onto somebody else.
 */
const MIN_PHONE_DIGITS = 11;

/** @returns {Record<string, any>} the raw user store */
function storeOf(c) {
  return c?.handler()?.userManager?.storage?.data ?? {};
}

/**
 * Public account id (`#1`, `#2`, …) — the same number `.status` prints.
 *
 * The id is stored on the row (`user.id`), not derived from the position of
 * the jid inside the store: with a positional id, deleting one account shifted
 * everybody below it and `.whois` showed the wrong number.
 *
 * @param {import('../context.js').Ctx} c
 * @param {string} jid
 * @returns {number} 0 when unknown
 */
export function userIdOf(c, jid) {
  if (!jid) return 0;
  try {
    const userManager = c?.handler()?.userManager;

    const id = canonicalJid(jid) || normalizeJid(jid);

    /* a LID may only be stored as the `lid` field of a phone-number row */
    const key = userManager?.keyOf?.(id) || id;
    const store = storeOf(c);
    if (!key || !store[key]) return 0;

    const stable = userManager?.stableId?.(key);
    if (stable) return stable;

    /* legacy rows (written before ids were stored) still get their old number */
    return Object.keys(store).indexOf(key) + 1;
  } catch (e) {
    /* an id is cosmetic: `.status` must never fail because of it */
    c?.handler?.()?.pen?.Debug?.("userIdOf", e?.message ?? e);
    return 0;
  }
}

/**
 * Find a stored jid by any of the supported identifiers.
 *
 * @param {import('../context.js').Ctx} c
 * @param {string|number} token
 * @returns {{jid: string, via: string}|null}
 */
export function findUser(c, token) {
  if (token === undefined || token === null) return null;
  /* accept what the bot itself prints: `.status` shows "#7", `.c` examples use
   * "2" — both must resolve to the same account */
  const raw = String(token).trim().replace(/^@/, "").replace(/^#/, "");
  if (!raw) return null;

  const store = storeOf(c);
  const keys = Object.keys(store);
  if (!keys.length) return null;

  /* 1. numeric — the ambiguity that made `.whois` show the wrong person:
   * "628528888" is a phone number, "2" is a public id. A long number must
   * never be read as an index, and a prefix must never be accepted when it
   * matches several accounts. */
  if (/^\d+$/.test(raw)) {
    const digits = raw.replace(/\D/g, "");

    /* phone-number form: exact match only, then a unique prefix */
    if (digits.length >= 7) {
      const exact =
        store[`${digits}${S_WHATSAPP_NET}`] !== undefined
          ? `${digits}${S_WHATSAPP_NET}`
          : keys.find((jid) => userPart(jid) === digits);

      if (exact) return { jid: exact, via: "phone" };

      /* A short token is a *truncated* number, not a prefix to match against:
       * "628528888" (9 digits) used to resolve to "628528888111" and `.whois`
       * then showed a stranger. A real phone number is at least 11 digits, so
       * only then is a unique prefix accepted. */
      if (digits.length >= MIN_PHONE_DIGITS) {
        const candidates = keys.filter((jid) => userPart(jid).startsWith(digits));
        if (candidates.length === 1) {
          return { jid: candidates[0], via: "phone-prefix" };
        }
      }

      /* unknown number: keep it, the caller decides what to say */
      return { jid: jidNormalizedUser(`${digits}${S_WHATSAPP_NET}`), via: "phone" };
    }

    /* short number: the public id printed as "#2" in the status card.
     * Look the id up on the row first; fall back to the old positional number
     * for databases that were written before ids existed. */
    const index = Number(raw);
    const byId = c?.handler()?.userManager?.jidById?.(index);
    if (byId) return { jid: byId, via: "id" };
    if (index >= 1 && index <= keys.length) {
      return { jid: keys[index - 1], via: "id" };
    }
    return null;
  }

  /* 3. vtag */
  const byVtag = keys.find(
    (jid) => String(store[jid]?.vtag ?? "").toLowerCase() === raw.toLowerCase(),
  );
  if (byVtag) return { jid: byVtag, via: "vtag" };

  /* 4. display name (exact, case-insensitive) */
  const byName = keys.find(
    (jid) => String(store[jid]?.name ?? "").toLowerCase() === raw.toLowerCase(),
  );
  if (byName) return { jid: byName, via: "name" };

  /* 5. jid prefix typed without the server part */
  const byJid = keys.find((jid) => jid.split("@")[0] === raw);
  if (byJid) return { jid: byJid, via: "jid" };

  return null;
}

/**
 * Resolve the target of a command, in the documented order.
 *
 * @param {import('../context.js').Ctx} c
 * @param {string|number} [token] the positional argument, if any
 * @returns {{jid: string, via: string}|null}
 */
export function resolveTarget(c, token) {
  /* 1. replied message — `participantJid` is already LID→PN resolved by the
   * context, which is why `.whois` on a reply used to show a different person */
  if (c?.quotedMessage) {
    const quoted =
      c.participantJid ||
      c.participant ||
      c.quoted?.sender ||
      c.contextInfo?.participant ||
      c.event?.message?.extendedTextMessage?.contextInfo?.participant;
    if (quoted) return { jid: canonicalJid(quoted) || normalizeJid(quoted), via: "reply" };
  }

  /* 2. mentions */
  if (Array.isArray(c?.mentionedJid) && c.mentionedJid.length) {
    const first = c.mentionedJid[0];
    return { jid: canonicalJid(first) || normalizeJid(first), via: "mention" };
  }

  /* 3-5. the argument itself */
  return findUser(c, token);
}

export default { findUser, resolveTarget, userIdOf };
