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
 * IDENTITY — one person, two identifiers
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Newer WhatsApp groups address members by **LID** (`123@lid`) instead of the
 * phone-number jid (`628xx@s.whatsapp.net`). Both point at the same person, but
 * the bot only knows the phone-number form:
 *
 *   - `config.owners` holds phone numbers, so `isOwner("123@lid")` said *false*
 *     and the owner lost access inside freshly created groups,
 *   - `.whois` on a LID participant looked up a different (or empty) row, so a
 *     reply or a mention showed somebody else's profile,
 *   - every LID message could create a second database row for one person.
 *
 * This module keeps the mapping in one place and resolves it without ever
 * throwing: a lookup failure means "unknown", never a crash. Sources, in order:
 *
 *   1. the cache filled by earlier resolutions,
 *   2. the group participant list (`lid` / `phoneNumber` pairs),
 *   3. `sock.signalRepository.lidMapping.getPNForLID`.
 */

import { jidNormalizedUser } from "baileys";

/** @type {Map<string, string>} lid → pn */
const LID_TO_PN = new Map();

/** @type {Map<string, string>} pn → lid */
const PN_TO_LID = new Map();

/** keep the caches from growing without bound on a long session. */
const MAX_ENTRIES = 5000;

/**
 * @param {string} jid
 * @returns {string} `user@server`, device suffix removed
 */
export function normalizeJid(jid) {
  if (!jid) return "";
  try {
    return jidNormalizedUser(String(jid));
  } catch {
    return String(jid).trim();
  }
}

/**
 * Normalise a phone number to international digits, without `+` and without a
 * trunk prefix.
 *
 * Owners are written the way a human writes them — `0883…` — while WhatsApp
 * only ever speaks international digits (`62883…`). Comparing the two directly
 * is why a second owner added from the phone's own dialler never matched.
 *
 * @param {string} value
 * @returns {string} digits only, "" when there are none
 */
export function phoneDigits(value) {
  let digits = String(value ?? "").replace(/[^0-9]/g, "");
  if (!digits) return "";
  /* 0062… (international prefix as dialled) */
  if (digits.startsWith("00")) digits = digits.slice(2);
  /* 0… is the national form: 0883… → 62883… */
  else if (digits.startsWith("0")) digits = `62${digits.slice(1)}`;
  /* 62 0 8xx… — a stray trunk zero after the country code */
  else if (digits.startsWith("620")) digits = `62${digits.slice(3)}`;
  return digits;
}

/** @param {string} jid */
export function isLid(jid) {
  return normalizeJid(jid).endsWith("@lid");
}

/** @param {string} jid */
export function isPn(jid) {
  return normalizeJid(jid).endsWith("@s.whatsapp.net");
}

/** @param {string} jid */
export function userPart(jid) {
  return normalizeJid(jid).split("@")[0].split(":")[0];
}

/** test hook / fresh session. */
export function clearIdentityCache() {
  LID_TO_PN.clear();
  PN_TO_LID.clear();
}

/**
 * Remember that these two jids are the same person. Direction is read from the
 * server part, so the caller can pass them in any order.
 *
 * @param {string} a
 * @param {string} b
 * @returns {{lid: string, pn: string}|null}
 */
export function linkIdentity(a, b) {
  const first = normalizeJid(a);
  const second = normalizeJid(b);

  const lid = isLid(first) ? first : isLid(second) ? second : "";
  const pn = isPn(first) ? first : isPn(second) ? second : "";

  if (!lid || !pn) return null;

  if (LID_TO_PN.size > MAX_ENTRIES) LID_TO_PN.clear();
  if (PN_TO_LID.size > MAX_ENTRIES) PN_TO_LID.clear();

  LID_TO_PN.set(lid, pn);
  PN_TO_LID.set(pn, lid);

  return { lid, pn };
}

/**
 * Cached phone-number jid for a LID (or the jid itself when it is already a PN).
 * @param {string} jid
 * @returns {string} "" when unknown
 */
export function pnOf(jid) {
  const id = normalizeJid(jid);
  if (!id) return "";
  if (isPn(id)) return id;
  return LID_TO_PN.get(id) ?? "";
}

/**
 * Cached LID for a phone-number jid.
 * @param {string} jid
 * @returns {string} "" when unknown
 */
export function lidOf(jid) {
  const id = normalizeJid(jid);
  if (!id) return "";
  if (isLid(id)) return id;
  return PN_TO_LID.get(id) ?? "";
}

/**
 * Pick the LID / PN pair out of a group metadata participant.
 * @param {any} participant
 * @returns {{lid: string, pn: string}|null}
 */
export function pairFromParticipant(participant) {
  if (!participant) return null;

  const id = normalizeJid(participant.id ?? "");
  const lid = normalizeJid(participant.lid ?? "");
  const pn = normalizeJid(participant.phoneNumber ?? participant.pn ?? "");

  const candidateLid = isLid(lid) ? lid : isLid(id) ? id : "";
  const candidatePn = isPn(pn) ? pn : isPn(id) ? id : "";

  if (!candidateLid || !candidatePn) return null;
  return linkIdentity(candidateLid, candidatePn);
}

/**
 * Scan a group metadata object and cache every pair it carries.
 * @param {any} metadata
 * @returns {number} how many pairs were linked
 */
export function learnFromMetadata(metadata) {
  const participants = Array.isArray(metadata?.participants)
    ? metadata.participants
    : [];
  let linked = 0;
  for (const participant of participants) {
    if (pairFromParticipant(participant)) linked++;
  }
  return linked;
}

/**
 * Resolve a jid to the phone-number form when possible.
 *
 * Never throws: every lookup is guarded, because this runs on the hot path of
 * message handling and an exception here used to take the whole handler down.
 *
 * @param {string} jid
 * @param {{sock?: any, metadata?: any, timeout?: number}} [context]
 * @returns {Promise<{jid: string, lid: string, pn: string, resolved: boolean, via: string}>}
 */
export async function resolveIdentity(jid, context = {}) {
  const id = normalizeJid(jid);
  const result = { jid: id, lid: isLid(id) ? id : "", pn: isPn(id) ? id : "", resolved: false, via: "none" };

  if (!id) return result;

  /* already a phone number */
  if (isPn(id)) {
    const lid = lidOf(id);
    return { ...result, lid, resolved: true, via: lid ? "cache" : "pn" };
  }

  /* LID: memory first */
  const cached = LID_TO_PN.get(id);
  if (cached) {
    return { jid: cached, lid: id, pn: cached, resolved: true, via: "cache" };
  }

  /* LID: group metadata */
  try {
    const metadata = context.metadata;
    if (metadata?.participants?.length) {
      learnFromMetadata(metadata);
      const found = LID_TO_PN.get(id);
      if (found) {
        return { jid: found, lid: id, pn: found, resolved: true, via: "metadata" };
      }
    }
  } catch {
    /* metadata is a cache, not a source of truth */
  }

  /* LID: socket mapping store */
  try {
    const mapping = context.sock?.signalRepository?.lidMapping;
    if (mapping?.getPNForLID) {
      const pn = normalizeJid(await mapping.getPNForLID(id));
      if (isPn(pn)) {
        linkIdentity(id, pn);
        return { jid: pn, lid: id, pn, resolved: true, via: "socket" };
      }
    }
  } catch {
    /* Baileys keeps the lid mapping in memory only after a session refresh;
     * a miss here is normal, not an error worth surfacing */
  }

  return result;
}

/**
 * Synchronous best-effort conversion, for call sites that cannot await.
 * Prefers a known PN, otherwise returns the jid untouched.
 * @param {string} jid
 * @returns {string}
 */
export function canonicalJid(jid) {
  const id = normalizeJid(jid);
  if (!id) return "";
  if (isPn(id)) return id;
  return LID_TO_PN.get(id) ?? id;
}

export default {
  canonicalJid,
  clearIdentityCache,
  isLid,
  isPn,
  learnFromMetadata,
  lidOf,
  linkIdentity,
  normalizeJid,
  pairFromParticipant,
  pnOf,
  resolveIdentity,
  userPart,
};
