/**
 * Copyright (C) 2025-2026 Ryuhan
 * SPDX-License-Identifier: MPL-2.0
 *
 * Per-chat device-metadata ghosting ("spoof device").
 * When a chat is ghosted, outgoing messages have their cosmetic
 * device metadata (deviceListMetadata) stripped before sending.
 * NOTE: sender JID + Signal envelope stay intact — WhatsApp needs
 * them to route/decrypt. True sender anonymity is impossible.
 */

import fs from "node:fs";
import { getFile } from "./data.js";

const FILE = getFile("spoof.json");

/** @type {Set<string>} */
const ghosted = new Set();

try {
  const raw = fs.readFileSync(FILE, "utf8");
  const j = JSON.parse(raw);
  for (const jid of Array.isArray(j?.chats) ? j.chats : []) ghosted.add(jid);
} catch {
  /* no store yet */
}

function save() {
  try {
    fs.writeFileSync(FILE, JSON.stringify({ chats: [...ghosted] }));
  } catch {}
}

export function isGhosted(chatJid) {
  return !!chatJid && ghosted.has(chatJid);
}

export function setGhost(chatJid, on) {
  if (!chatJid) return false;
  if (on) ghosted.add(chatJid);
  else ghosted.delete(chatJid);
  save();
  return on;
}

export function toggleGhost(chatJid) {
  const next = !isGhosted(chatJid);
  setGhost(chatJid, next);
  return next;
}

export function ghostedChats() {
  return [...ghosted];
}

/**
 * Strip cosmetic device metadata from message content (mutates).
 * Safe: deviceListMetadata is advisory; routing/crypto untouched.
 */
export function stripDeviceMeta(node, depth = 0) {
  if (!node || typeof node !== "object" || depth > 12) return node;
  if (Array.isArray(node)) {
    for (const v of node) stripDeviceMeta(v, depth + 1);
    return node;
  }
  if ("deviceListMetadata" in node) {
    try {
      delete node.deviceListMetadata;
    } catch {}
  }
  for (const v of Object.values(node)) {
    if (v && typeof v === "object") stripDeviceMeta(v, depth + 1);
  }
  return node;
}
