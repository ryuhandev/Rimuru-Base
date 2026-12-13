/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 */

import { createCanvas, loadImage } from "@napi-rs/canvas";

/**
 * Image hosting used by `.setav` / `.setbg` (and anything else that needs a
 * public URL for a locally produced image).
 *
 * Zass CDN accepts a multipart POST with a single `file` field and answers:
 *   { "success": true, "url": "https://cdn.zass.in/<id>.<ext>",
 *     "fileName": "...", "fileId": "...", "size": 123 }
 *
 * Override with the `UPLOAD_ENDPOINT` env var if the host ever moves.
 */
const DEFAULT_UPLOAD_ENDPOINT = "https://cdn.zass.in/upload";
const UPLOAD_ENDPOINT =
  (typeof process !== "undefined" && process.env?.UPLOAD_ENDPOINT?.trim()) ||
  DEFAULT_UPLOAD_ENDPOINT;

/** Hard cap on the upload request (ms). */
const UPLOAD_TIMEOUT = 60_000;

/** Longest edge kept when re-encoding — plenty for a 910x652 card. */
const MAX_EDGE = 1280;

/**
 * Map a media mimetype to a sensible file extension.
 * @param {string} [mimetype]
 * @returns {string}
 */
function extFromMime(mimetype) {
  if (!mimetype) return "jpg";
  const map = {
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
  };
  return map[mimetype.toLowerCase()] || "jpg";
}

/**
 * Normalise an uploaded picture: decode it, cap the longest edge and re-encode
 * as JPEG. WhatsApp photos are frequently 2-4 MB (and sometimes 4000px wide),
 * which is wasteful to store in `user.json` and slow to decode on every render.
 *
 * Never throws: any failure returns the original buffer untouched, so an
 * exotic format can still be uploaded as-is.
 *
 * @param {Buffer} buffer
 * @param {string} [mimetype]
 * @returns {Promise<{ buffer: Buffer, mimetype: string }>}
 */
export async function normalizeImage(buffer, mimetype) {
  const original = { buffer, mimetype: mimetype || "image/jpeg" };
  /* animations would be flattened by a re-encode — leave them alone */
  if ((mimetype || "").toLowerCase() === "image/gif") return original;

  try {
    const img = await loadImage(buffer);
    const { width, height } = img;
    if (!width || !height) return original;

    const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
    /* small enough and already a JPEG? keep the bytes as they are */
    if (scale === 1 && /jpe?g/i.test(mimetype || "")) return original;

    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext("2d");
    /* white base so transparent PNGs do not turn black in JPEG */
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return {
      buffer: canvas.toBuffer("image/jpeg", 0.92),
      mimetype: "image/jpeg",
    };
  } catch {
    return original;
  }
}

/**
 * Upload a buffer to Zass CDN and return the public URL.
 *
 * @param {Buffer} buffer - raw image bytes
 * @param {string} [mimetype] - e.g. "image/jpeg"; used to name/type the file
 * @returns {Promise<string>} the hosted image URL
 * @throws if the upload fails or the response carries no usable URL
 */
export async function uploadImage(buffer, mimetype) {
  if (!buffer || !buffer.length) throw new Error("Empty image buffer.");

  const type = mimetype || "image/jpeg";
  const ext = extFromMime(type);
  const fileName = `status-${Date.now().toString(36)}.${ext}`;

  const form = new FormData();
  form.append("file", new Blob([buffer], { type }), fileName);

  const res = await fetch(UPLOAD_ENDPOINT, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT),
  });
  if (!res.ok) throw new Error(`Upload failed with status ${res.status}.`);

  /* Zass answers JSON; tolerate a bare-text URL from other hosts */
  const raw = await res.text();
  let url = "";
  try {
    const json = JSON.parse(raw);
    if (json?.success === false)
      throw new Error(json?.message || "Upload rejected.");
    url = typeof json?.url === "string" ? json.url.trim() : "";
  } catch (err) {
    if (err instanceof SyntaxError) url = raw.trim();
    else throw err;
  }

  if (!/^https?:\/\/\S+$/i.test(url)) {
    throw new Error(`Unexpected upload response: ${raw.slice(0, 120)}`);
  }
  return url;
}

export { UPLOAD_ENDPOINT };
