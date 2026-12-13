/**
 * Copyright (C) 2025-2026 Ryuhan
 * SPDX-License-Identifier: MPL-2.0
 *
 * Teach Baileys to mark CHAT_THEME_SETTING protocol messages as media.
 *
 * WhatsApp delivers a theme change on the wire like a media stanza: the
 * top-level message has `type="media"` and every encrypted payload carries
 * `mediatype="chat_theme"`. Baileys derives those attrs from the message
 * content; without this patch it labels the theme protocol message as text
 * and clients ignore it.
 *
 * The edit is idempotent and only applies to the exact source block of the
 * installed version; a future Baileys upgrade that changes the block leaves
 * the file untouched and prints a warning instead of corrupting it.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, "node_modules", "baileys", "lib", "Socket", "messages-send.js");

if (!existsSync(target)) process.exit(0);

const source = readFileSync(target, "utf8");
if (source.includes("CHAT_THEME_SETTING")) {
  console.log("[patch-baileys] chat theme already patched");
  process.exit(0);
}

const needle = `            const mediaType = getMediaType(message.pollCreationOptionImageMessage
                ? (normalizeMessageContent(message) ?? message)
                : (message.associatedChildMessage?.message ?? message));`;

const replacement = `            const mediaMessage = message.pollCreationOptionImageMessage
                ? (normalizeMessageContent(message) ?? message)
                : (message.associatedChildMessage?.message ?? message);
            const mediaType = mediaMessage?.protocolMessage?.type === proto.Message.ProtocolMessage.Type.CHAT_THEME_SETTING
                ? 'chat_theme'
                : getMediaType(mediaMessage);`;

if (!source.includes(needle)) {
  console.warn(
    "[patch-baileys] messages-send.js mediaType block not found; chat themes may not render",
  );
  process.exit(0);
}

writeFileSync(target, source.replace(needle, replacement));
console.log("[patch-baileys] chat theme support added");
