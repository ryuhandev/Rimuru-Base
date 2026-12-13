/**
 * Copyright (C) 2025-2026 Ryuhan
 * SPDX-License-Identifier: MPL-2.0
 *
 * Group chat themes (CHAT_THEME_SETTING protocol message).
 *
 * WhatsApp applies a theme with a protocol message of type 34 carrying a
 * `chatThemeSetting`. Baileys 7.1.1 ships the protobuf definition but no
 * helper, so this module builds the payload, uploads a custom wallpaper with
 * the correct `chat-wallpaper-image` media type, and relays it.
 *
 * A custom wallpaper is not a normal image message: WhatsApp expects it as
 * encrypted media at /mms/chat-wallpaper-image, derived with the
 * "WhatsApp Chat Wallpaper Keys" HKDF info. The media maps are extended at
 * import time because this Baileys build does not know that media type yet.
 */

import { promises as fs } from "node:fs";
import {
  MEDIA_HKDF_KEY_MAPPING,
  MEDIA_PATH_MAP,
  encryptedStream,
  proto,
} from "baileys";

/** Preset bubble/theme colour names accepted by WhatsApp Web. */
export const COLOR_PRESETS = [
  "Red",
  "Royal-Blue",
  "Pink",
  "Emerald",
  "Warm-Yellow",
  "Sunrise-Orange",
  "Pearl-Indigo",
  "Dark-Cerulean",
  "Tyrian-Purple",
  "Dune-Mono",
  "Cream",
  "Lemon",
  "Lime",
  "Brown",
  "Charcoal-Green",
  "Merino-Teal",
  "Persian-Plum",
  "Sky-Blue",
  "Default",
  "Default-Blue",
  "Default-Mono",
  "WhatsApp-Green",
];

/** Theme variants understood by WhatsApp Web. */
export const COLOR_VARIANTS = ["Tonal", "Minimal"];

const RESET_WORDS = new Set(["clear", "reset", "default", "off", "hapus"]);
const WALLPAPER_MEDIA_TYPE = "chat-wallpaper-image";

/* Teach this Baileys build about the wallpaper media type. The defaults are
 * plain objects read lazily by getWAUploadToServer()/getMediaKeys(), so
 * extending them here is enough for uploads and encryption. A newer build
 * that already ships the entry is left untouched. */
try {
  if (!(WALLPAPER_MEDIA_TYPE in MEDIA_HKDF_KEY_MAPPING)) {
    MEDIA_HKDF_KEY_MAPPING[WALLPAPER_MEDIA_TYPE] = "Chat Wallpaper";
  }
  if (!(WALLPAPER_MEDIA_TYPE in MEDIA_PATH_MAP)) {
    MEDIA_PATH_MAP[WALLPAPER_MEDIA_TYPE] = "/mms/chat-wallpaper-image";
  }
} catch {
  /* frozen defaults: the build already handles the media type itself */
}

function argb(hex) {
  const clean = String(hex ?? "").trim().replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(clean)) {
    throw new Error("warna harus format #RRGGBB");
  }
  return (0xff000000 + Number.parseInt(clean, 16)) >>> 0;
}

/**
 * Normalize a bubble/theme id: `pink`, `Pink`, `pink@tonal`, and
 * `Royal-Blue@Tonal@Minimal` all get canonical casing.
 *
 * @param {string} value
 * @returns {string}
 */
export function normalizeColorSchemeId(value) {
  const raw = String(value ?? "").trim();
  if (!raw) throw new Error("colorSchemeId tidak boleh kosong");

  const [base, ...variants] = raw.split("@");
  const preset = COLOR_PRESETS.find(
    (p) => p.toLowerCase() === base.trim().toLowerCase(),
  );
  if (!preset) return raw;

  const normalized = variants
    .map((v) => v.trim())
    .filter(Boolean)
    .map((v) => v.charAt(0).toUpperCase() + v.slice(1).toLowerCase())
    .filter((v) => COLOR_VARIANTS.includes(v));

  return [preset, ...normalized].join("@");
}

function normalizeWallpaperSource(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value === "string" || value instanceof URL) return { url: value };
  if (value && typeof value === "object") return value;
  throw new Error("wallpaper tidak valid");
}

/* Baileys' encryptedStream expects a pino-style logger (lowercase methods),
 * while the bot's Pen exposes Debug/Warn/Error. Wrap it so both work. */
function mediaLogger(logger) {
  if (!logger) return undefined;
  if (typeof logger.debug === "function") return logger;

  const pick = (lower, upper) => logger[lower] ?? logger[upper];
  const bind = (lower, upper) => {
    const fn = pick(lower, upper);
    return typeof fn === "function" ? fn.bind(logger) : undefined;
  };

  return {
    trace: bind("trace", "Debug"),
    debug: bind("debug", "Debug"),
    info: bind("info", "Info"),
    warn: bind("warn", "Warn"),
    error: bind("error", "Error"),
  };
}

/**
 * Build the `chatThemeSetting` object from the loose shapes accepted by
 * `sendMessage({ chatTheme })`.
 *
 * @param {any} input
 * @returns {Promise<Record<string, any>>}
 */
async function normalizeTheme(input, sock, options) {
  if (input == null) throw new Error("chatTheme tidak boleh kosong");

  /** @type {Record<string, any>} */
  let theme;
  if (typeof input === "string") {
    const value = input.trim();
    if (RESET_WORDS.has(value.toLowerCase())) {
      theme = { clear: true };
    } else if (value.startsWith("#")) {
      theme = { color: value };
    } else {
      theme = { colorSchemeId: value };
    }
  } else if (typeof input === "object") {
    theme = { ...input };
  } else {
    throw new Error("chatTheme harus string atau object");
  }

  if (theme.clear === true || theme.reset === true) {
    return { settingTimestampMs: Date.now(), clearTheme: true };
  }

  if (theme.theme != null && theme.colorSchemeId == null) {
    theme.colorSchemeId = theme.theme;
  }

  if (theme.color != null) {
    const value = argb(theme.color);
    theme.solidColor = {
      backgroundLightArgb: value,
      backgroundDarkArgb: value,
      isDoodleEnabled: theme.doodle === true,
    };
  } else if (typeof theme.solidColor === "string") {
    const value = argb(theme.solidColor);
    theme.solidColor = {
      backgroundLightArgb: value,
      backgroundDarkArgb: value,
      isDoodleEnabled: theme.doodle === true,
    };
  }

  if (theme.wallpaper != null && theme.customImage == null) {
    theme.customImage = { image: theme.wallpaper };
  }
  if (theme.stockWallpaper != null && theme.stockImage == null) {
    theme.stockImage = { stockImageId: theme.stockWallpaper };
  }
  if (typeof theme.stockImage === "string") {
    theme.stockImage = { stockImageId: theme.stockImage };
  }
  if (typeof theme.animatedWallpaper === "string") {
    theme.animatedWallpaper = {
      animatedWallpaperId: theme.animatedWallpaper,
    };
  }
  if (theme.defaultWallpaper === true) theme.defaultWallpaper = {};

  if (theme.customImage != null) {
    if (
      Buffer.isBuffer(theme.customImage) ||
      theme.customImage instanceof Uint8Array ||
      typeof theme.customImage === "string" ||
      theme.customImage instanceof URL
    ) {
      theme.customImage = { image: theme.customImage };
    }
    if (theme.customImage.image == null) {
      throw new Error("customImage.image wajib diisi");
    }
    if (!sock?.waUploadToServer) {
      throw new Error("socket belum siap untuk upload wallpaper");
    }

    const uploaded = await uploadWallpaper(
      sock,
      theme.customImage.image,
      options,
    );
    theme.customImage = {
      ...uploaded,
      dimLevel: Number(theme.customImage.dimLevel ?? theme.dimLevel ?? 0) || 0,
    };
  }

  if (theme.stockImage && theme.dimLevel != null) {
    theme.stockImage.dimLevel = Number(theme.dimLevel) || 0;
  }
  if (theme.animatedWallpaper && theme.dimLevel != null) {
    theme.animatedWallpaper.dimLevel = Number(theme.dimLevel) || 0;
  }

  const wallpapers = [
    theme.defaultWallpaper,
    theme.solidColor,
    theme.stockImage,
    theme.customImage,
    theme.animatedWallpaper,
  ].filter((v) => v != null);

  if (wallpapers.length > 1) {
    throw new Error("pilih satu wallpaper (customImage/stockImage/solidColor)");
  }

  const setting = { settingTimestampMs: Date.now() };

  if (theme.colorSchemeId != null) {
    setting.colorSchemeId = normalizeColorSchemeId(theme.colorSchemeId);
  }
  if (theme.defaultWallpaper != null) {
    setting.defaultWallpaper = theme.defaultWallpaper;
  }
  if (theme.solidColor != null) setting.solidColor = theme.solidColor;
  if (theme.stockImage != null) setting.stockImage = theme.stockImage;
  if (theme.customImage != null) setting.customImage = theme.customImage;
  if (theme.animatedWallpaper != null) {
    setting.animatedWallpaper = theme.animatedWallpaper;
  }

  const hasContent =
    setting.colorSchemeId != null ||
    setting.defaultWallpaper != null ||
    setting.solidColor != null ||
    setting.stockImage != null ||
    setting.customImage != null ||
    setting.animatedWallpaper != null;

  if (!hasContent) {
    throw new Error("chatTheme butuh colorSchemeId, wallpaper, atau clear");
  }

  return setting;
}

/**
 * Upload an encrypted chat wallpaper and return the customImage fields.
 *
 * @param {import("baileys").WASocket} sock
 * @param {Buffer|Uint8Array|string|URL|{url?: string}} image
 * @param {{logger?: any, options?: any, mediaUploadTimeoutMs?: number}} [options]
 */
export async function uploadWallpaper(sock, image, options = {}) {
  const source = normalizeWallpaperSource(image);
  const encrypted = await encryptedStream(source, WALLPAPER_MEDIA_TYPE, {
    logger: mediaLogger(options.logger),
    opts: options.options,
  });

  try {
    const uploaded = await sock.waUploadToServer(encrypted.encFilePath, {
      fileEncSha256B64: encrypted.fileEncSha256.toString("base64"),
      mediaType: WALLPAPER_MEDIA_TYPE,
      timeoutMs: options.mediaUploadTimeoutMs,
    });
    if (!uploaded?.directPath) {
      throw new Error("upload wallpaper gagal: directPath kosong");
    }
    return {
      directPath: uploaded.directPath,
      mediaKey: encrypted.mediaKey,
      fileEncSha256: encrypted.fileEncSha256,
      fileSha256: encrypted.fileSha256,
    };
  } finally {
    await fs.unlink(encrypted.encFilePath).catch(() => {});
  }
}

/**
 * Turn a `chatTheme` value into a raw Baileys message content object.
 *
 * @param {import("baileys").WASocket} sock
 * @param {any} input
 * @param {{logger?: any, options?: any, mediaUploadTimeoutMs?: number}} [options]
 * @returns {Promise<import("baileys").proto.IMessage>}
 */
export async function prepareChatTheme(sock, input, options = {}) {
  const setting = await normalizeTheme(input, sock, options);
  return {
    protocolMessage: {
      type: proto.Message.ProtocolMessage.Type.CHAT_THEME_SETTING,
      chatThemeSetting: setting,
    },
  };
}

/**
 * Send a theme directly through the socket.
 *
 * @param {import("baileys").WASocket} sock
 * @param {string} jid
 * @param {any} input
 * @param {{logger?: any, options?: any, messageId?: string, mediaUploadTimeoutMs?: number}} [options]
 */
export async function sendChatTheme(sock, jid, input, options = {}) {
  const content = await prepareChatTheme(sock, input, options);
  await sock.relayMessage(jid, content, {
    messageId: options.messageId,
    additionalAttributes: { type: "media" },
  });
  return content;
}

export default sendChatTheme;
