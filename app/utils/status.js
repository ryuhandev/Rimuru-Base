/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 *
 * Status audience helper. Builds the `statusJidList` for a personal Status
 * while honoring the account's Status privacy setting, so a post never fans
 * out to contacts the owner excluded ("My contacts except…"), to blocked
 * contacts, or to anyone at all when the setting is "nobody".
 */

import { jidNormalizedUser } from "baileys";

function childNode(node, tag) {
  const content = node?.content;
  if (!Array.isArray(content)) return undefined;
  return content.find((n) => n?.tag === tag);
}

function isPnJid(jid) {
  return typeof jid === "string" && jid.endsWith("@s.whatsapp.net");
}

/**
 * Resolve any JID (PN or LID) to the phone-number form used by audiences.
 * @param {import('baileys').WASocket} sock
 * @param {string} jid
 */
async function resolveToPn(sock, jid) {
  if (!jid || typeof jid !== "string") return "";
  const norm = jidNormalizedUser(jid);
  if (isPnJid(norm)) return norm;
  if (!norm.endsWith("@lid")) return "";
  try {
    const pn = await sock?.signalRepository?.lidMapping?.getPNForLID?.(norm);
    return pn ? jidNormalizedUser(pn) : "";
  } catch {
    return "";
  }
}

/**
 * Read the Status privacy setting (and its exclusion list) plus the account's
 * blocklist. The privacy IQ is queried raw because the "contacts except" list
 * only comes back as `<user>` children on the `status` category.
 *
 * @param {import('baileys').WASocket} sock
 */
async function readStatusPrivacy(sock) {
  let value = "contacts";
  const excluded = new Set();

  try {
    const res = await sock.query({
      tag: "iq",
      attrs: { xmlns: "privacy", to: "s.whatsapp.net", type: "get" },
      content: [{ tag: "privacy", attrs: {} }],
    });
    const privacy = childNode(res, "privacy");
    const content = Array.isArray(privacy?.content) ? privacy.content : [];
    const category = content.find(
      (n) => n?.tag === "category" && n?.attrs?.name === "status",
    );
    if (category?.attrs?.value) value = category.attrs.value;

    let userNodes = (Array.isArray(category?.content)
      ? category.content
      : []
    ).filter((n) => n?.tag === "user");
    /* Some builds hang the list straight off <privacy>; over-excluding is
     * safe, under-excluding would leak. */
    if (!userNodes.length && value === "contact_blacklist") {
      userNodes = content.filter((n) => n?.tag === "user");
    }

    for (const user of userNodes) {
      for (const jid of [user?.attrs?.pn_jid, user?.attrs?.jid]) {
        const pn = await resolveToPn(sock, jid);
        if (pn) excluded.add(pn);
      }
    }
  } catch {
    try {
      const settings = await sock?.fetchPrivacySettings?.();
      if (settings?.status) value = settings.status;
    } catch {
      /* keep the contacts default */
    }
  }

  const blocked = new Set();
  try {
    for (const jid of (await sock?.fetchBlocklist?.()) || []) {
      const pn = await resolveToPn(sock, jid);
      if (pn) blocked.add(pn);
    }
  } catch {
    /* no blocklist available: nothing extra to exclude */
  }

  return { value, excluded, blocked };
}

/**
 * Every known contact in phone-number form: registered bot users, the contact
 * cache and anyone who ever chatted with the bot.
 *
 * @param {import('../context.js').Ctx} c
 */
function collectContacts(c) {
  const handler = c.handler();
  const sock = c.sock();
  const me = jidNormalizedUser(sock?.user?.id);
  const meLid = jidNormalizedUser(sock?.user?.lid);
  const contacts = new Set();

  const add = (jid) => {
    if (!jid || typeof jid !== "string") return;
    const norm = jidNormalizedUser(jid);
    if (!norm.endsWith("@s.whatsapp.net")) return;
    if (norm === me || norm === meLid) return;
    contacts.add(norm);
  };

  add(c.senderJid || c.sender);

  if (handler?.contactCache) {
    for (const key of handler.contactCache.keys?.() || []) add(key);
  }
  const users = handler?.userManager?.storage?.data;
  if (users) for (const jid of Object.keys(users)) add(jid);
  const chats = handler?.chatManager?.storage?.data;
  if (chats) for (const jid of Object.keys(chats)) add(jid);

  return contacts;
}

/**
 * Audience for a personal Status, already filtered by the owner's privacy
 * setting and blocklist.
 *
 * @param {import('../context.js').Ctx} c
 * @returns {Promise<{ audience: string[], privacy: string }>}
 */
export async function getStatusAudience(c) {
  const contacts = collectContacts(c);
  const { value, excluded, blocked } = await readStatusPrivacy(c.sock());

  let audience;
  switch (value) {
    case "none":
      audience = [];
      break;
    case "contact_blacklist":
      audience = [...contacts].filter((jid) => !excluded.has(jid));
      break;
    case "contacts":
    case "all":
      audience = [...contacts];
      break;
    default:
      /* Unknown mode (e.g. close friends): never fan out blindly. */
      audience = [];
      break;
  }

  return {
    audience: audience.filter((jid) => !blocked.has(jid)),
    privacy: value,
  };
}
