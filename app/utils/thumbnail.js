/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 *
 * JPEG thumbnails for outgoing media.
 *
 * Why this exists: Baileys fills `jpegThumbnail` with `generateThumbnail()` →
 * `extractImageThumb()`, which needs **sharp or jimp**. This project ships
 * neither (sharp is only an optional dynamic require), so that call throws
 * "No image processing library available", the error is swallowed by Baileys
 * and the outgoing image ends up with **no thumbnail at all** — WhatsApp then
 * renders an empty/blurred placeholder until the full picture is downloaded.
 *
 * The fix: build the thumbnail ourselves with @napi-rs/canvas (already a hard
 * dependency) and pass it in the message content. Baileys keeps a thumbnail
 * that is already present (`typeof uploadData.jpegThumbnail === "undefined"`
 * gates its own generation), so ours is used as-is.
 */

import { createCanvas, loadImage } from "@napi-rs/canvas";

/**
 * Default thumbnail width. Deliberately generous: WhatsApp upscales the
 * placeholder to fill the bubble, so a 200px thumb turns into visible blocks
 * on a phone screen. 720px stays smooth while keeping the whole message
 * comfortably small (a JPEG this size is typically 20-60 KB).
 */
const DEFAULT_WIDTH = 720;
/** Tallest edge, so a panorama does not produce a huge strip. */
const MAX_HEIGHT = 1280;
/** Hard ceiling for the encoded thumbnail. */
const MAX_BYTES = 96 * 1024;
/** Refuse to download absurd remote images while building a thumbnail. */
const MAX_REMOTE_BYTES = 12 * 1024 * 1024;
const FETCH_TIMEOUT = 8_000;

/**
 * Read an image source into a Buffer.
 *
 * @param {Buffer|Uint8Array|string|{url?: string}|null|undefined} input
 * @returns {Promise<Buffer|null>}
 */
async function toBuffer(input) {
  if (!input) return null;
  if (Buffer.isBuffer(input)) return input.length ? input : null;
  if (input instanceof Uint8Array) return Buffer.from(input);

  let url;
  if (typeof input === "string") url = input;
  else if (typeof input === "object" && input.url) url = input.url;
  if (!url || !/^https?:\/\//i.test(url)) return null;

  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT),
    });
    if (!res.ok) return null;
    const declared = Number(res.headers.get("content-length") || 0);
    if (declared && declared > MAX_REMOTE_BYTES) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > MAX_REMOTE_BYTES ? null : buf;
  } catch {
    return null;
  }
}

/**
 * Generate a small JPEG thumbnail from an image buffer (or URL).
 *
 * The result is a valid JPEG (starts with FF D8 FF), at most `width` px wide,
 * never taller than {@link MAX_HEIGHT} and always under {@link MAX_BYTES}.
 * Any failure returns `null` — callers must treat a thumbnail as optional.
 *
 * @param {Buffer|Uint8Array|string|{url?: string}} input
 * @param {{width?: number, quality?: number, maxBytes?: number}} [options]
 * @returns {Promise<Buffer|null>}
 */
export async function generateThumbnail(input, options = {}) {
  const width = Math.max(
    16,
    Math.min(1280, Number(options.width) || DEFAULT_WIDTH),
  );
  const maxBytes = Number(options.maxBytes) || MAX_BYTES;

  const buffer = await toBuffer(input);
  if (!buffer) return null;

  try {
    const img = await loadImage(buffer);
    const srcW = img.width;
    const srcH = img.height;
    if (!srcW || !srcH) return null;

    /* fit inside width × MAX_HEIGHT, preserving the aspect ratio.
     * Sources smaller than the cap keep their own size: the thumbnail is never
     * downscaled further than necessary. */
    let scale = Math.min(width / srcW, MAX_HEIGHT / srcH, 1);

    let quality = Number(options.quality) || 0.9;

    for (let attempt = 0; attempt < 5; attempt++) {
      const w = Math.max(1, Math.round(srcW * scale));
      const h = Math.max(1, Math.round(srcH * scale));

      const canvas = createCanvas(w, h);
      const ctx = canvas.getContext("2d");
      /* white base: JPEG has no alpha, and transparent PNGs would go black */
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);

      const jpeg = await canvas.encode("jpeg", quality);
      if (jpeg.length <= maxBytes) return jpeg;

      /* too big: lower the quality first, then shrink */
      if (quality > 0.5) quality -= 0.16;
      else scale *= 0.75;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Attach a generated thumbnail (and, if missing, the pixel dimensions) to an
 * outgoing Baileys message content object.
 *
 * ```js
 * await attachThumbnail(content);           // content = { image, caption }
 * await sock.sendMessage(jid, content);     // now carries jpegThumbnail
 * ```
 *
 * Safe no-op for non-media content, for content that already carries a
 * thumbnail, and when the image cannot be decoded. The value is a base64
 * string because that is exactly what Baileys itself assigns to
 * `jpegThumbnail`.
 *
 * @template T
 * @param {T} content
 * @param {{width?: number, logger?: {warn?: Function, debug?: Function}}} [options]
 * @returns {Promise<T>}
 */
export async function attachThumbnail(content, options = {}) {
  if (!content || typeof content !== "object") return content;

  const media = content.image ?? content.video;
  if (!media) return content;
  /* respect a thumbnail the caller already set (Baileys skips its own too) */
  if (content.jpegThumbnail !== undefined && content.jpegThumbnail !== null) {
    return content;
  }

  const thumb = await generateThumbnail(media, { width: options.width });
  if (!thumb) {
    options.logger?.warn?.("thumbnail: could not build a preview image");
    return content;
  }

  content.jpegThumbnail = thumb.toString("base64");

  /* Baileys only fills width/height alongside its own thumbnail computation,
   * which we just replaced — so provide them to keep the aspect placeholder. */
  if (content.width === undefined || content.height === undefined) {
    try {
      const img = await loadImage(await toBuffer(media));
      if (img.width && img.height) {
        if (!content.width) content.width = img.width;
        if (!content.height) content.height = img.height;
      }
    } catch {
      /* dimensions are cosmetic; ignore */
    }
  }

  return content;
}

export default generateThumbnail;
