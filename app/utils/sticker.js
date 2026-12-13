import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);

let sharp = null;
try {
  sharp = require("sharp");
} catch {
  sharp = null;
}

let canvasLib = null;
try {
  canvasLib = require("@napi-rs/canvas");
} catch {
  canvasLib = null;
}

const STICKER_SIZE = 512;

export function isWebp(buffer) {
  return (
    Buffer.isBuffer(buffer) &&
    buffer.length > 12 &&
    buffer.subarray(0, 4).toString() === "RIFF" &&
    buffer.subarray(8, 12).toString() === "WEBP"
  );
}

export function isGif(buffer) {
  return (
    Buffer.isBuffer(buffer) &&
    buffer.length > 6 &&
    (buffer.subarray(0, 6).toString() === "GIF87a" ||
      buffer.subarray(0, 6).toString() === "GIF89a")
  );
}

function tmpFile(ext) {
  return path.join(os.tmpdir(), `${crypto.randomBytes(6).toString("hex")}${ext}`);
}

async function imageToWebpSharp(buffer) {
  const meta = await sharp(buffer).metadata();
  const scale = Math.min(
    STICKER_SIZE / (meta.width || STICKER_SIZE),
    STICKER_SIZE / (meta.height || STICKER_SIZE),
    1,
  );
  const w = Math.max(1, Math.round((meta.width || STICKER_SIZE) * scale));
  const h = Math.max(1, Math.round((meta.height || STICKER_SIZE) * scale));
  return await sharp(buffer)
    .resize(w, h, {
      fit: "contain",
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .extend({
      top: Math.floor((STICKER_SIZE - h) / 2),
      bottom: Math.ceil((STICKER_SIZE - h) / 2),
      left: Math.floor((STICKER_SIZE - w) / 2),
      right: Math.ceil((STICKER_SIZE - w) / 2),
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .webp({ quality: 80 })
    .toBuffer();
}

async function imageToWebpCanvas(buffer) {
  const img = await canvasLib.loadImage(buffer);
  const scale = Math.min(STICKER_SIZE / img.width, STICKER_SIZE / img.height, 1);
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const canvas = canvasLib.createCanvas(STICKER_SIZE, STICKER_SIZE);
  canvas.getContext("2d").drawImage(img, (STICKER_SIZE - w) / 2, (STICKER_SIZE - h) / 2, w, h);
  return canvas.toBuffer("image/webp");
}

export async function imageToWebp(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error("Empty media buffer");
  if (sharp) return imageToWebpSharp(buffer);
  if (canvasLib) return imageToWebpCanvas(buffer);
  throw new Error("No image backend available (sharp / @napi-rs/canvas)");
}

let ffmpegBin;

export function detectFfmpeg() {
  if (ffmpegBin !== undefined) return ffmpegBin;
  const candidates = [];
  if (process.env.FFMPEG_BIN) candidates.push(process.env.FFMPEG_BIN);
  candidates.push("ffmpeg");
  try {
    const st = require("ffmpeg-static");
    candidates.push(typeof st === "string" ? st : st?.default);
  } catch {
    /* ignore */
  }
  for (const bin of candidates) {
    if (!bin) continue;
    try {
      execFileSync(bin, ["-version"], { stdio: "ignore" });
      ffmpegBin = bin;
      return bin;
    } catch {
      /* try next */
    }
  }
  ffmpegBin = null;
  return null;
}

export function videoToWebp(buffer, { seconds = 5 } = {}) {
  const bin = detectFfmpeg();
  if (!bin) {
    const err = new Error("Animated stickers need ffmpeg, which is not installed");
    err.code = "FFMPEG_MISSING";
    throw err;
  }
  return (async () => {
    const fluent = (await import("fluent-ffmpeg")).default;
    fluent.setFfmpegPath(bin);
    const inFile = tmpFile(".bin");
    const outFile = tmpFile(".webp");
    await fs.promises.writeFile(inFile, buffer);
    try {
      await new Promise((resolve, reject) => {
        fluent(inFile)
          .on("error", reject)
          .on("end", () => resolve(true))
          .addOutputOptions([
            "-vcodec",
            "libwebp",
            "-vf",
            "scale='min(512,iw)':'min(512,ih)':force_original_aspect_ratio=decrease,fps=15, pad=512:512:-1:-1:color=white@0.0, split [a][b]; [a] palettegen=reserve_transparent=on:transparency_color=ffffff [p]; [b][p] paletteuse",
            "-loop",
            "0",
            "-ss",
            "00:00:00",
            "-t",
            `00:00:${String(Math.min(Math.max(seconds, 1), 8)).padStart(2, "0")}`,
            "-preset",
            "default",
            "-an",
            "-vsync",
            "0",
          ])
          .toFormat("webp")
          .save(outFile);
      });
      return await fs.promises.readFile(outFile);
    } finally {
      await fs.promises.unlink(inFile).catch(() => {});
      await fs.promises.unlink(outFile).catch(() => {});
    }
  })();
}

export async function injectExif(webpBuffer, { pack = "Rimuru MD", author = "rimurumd", emojis = [""] } = {}) {
  if (!isWebp(webpBuffer)) throw new Error("Not a webp buffer");
  let webpmux;
  try {
    webpmux = require("node-webpmux");
  } catch {
    return webpBuffer;
  }
  const Img = webpmux.Image ?? webpmux.default?.Image;
  if (!Img) return webpBuffer;
  const json = {
    "sticker-pack-id": "rimuru-md",
    "sticker-pack-name": pack,
    "sticker-pack-publisher": author,
    emojis,
  };
  const head = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57,
    0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
  ]);
  const jsonBuff = Buffer.from(JSON.stringify(json), "utf-8");
  const exif = Buffer.concat([head, jsonBuff]);
  exif.writeUIntLE(jsonBuff.length, 14, 4);
  const inFile = tmpFile(".webp");
  const outFile = tmpFile(".webp");
  await fs.promises.writeFile(inFile, webpBuffer);
  try {
    const img = new Img();
    await img.load(inFile);
    img.exif = exif;
    await img.save(outFile);
    return await fs.promises.readFile(outFile);
  } finally {
    await fs.promises.unlink(inFile).catch(() => {});
    await fs.promises.unlink(outFile).catch(() => {});
  }
}

export async function toSticker(buffer, { pack, author, emojis, animated = false } = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error("Empty media buffer");
  let webp;
  if (isWebp(buffer) && !animated) {
    webp = buffer;
  } else if (animated) {
    try {
      webp = await videoToWebp(buffer);
    } catch (e) {
      if (e?.code === "FFMPEG_MISSING" && !isWebp(buffer)) throw e;
      webp = await imageToWebp(buffer);
    }
  } else {
    webp = await imageToWebp(buffer);
  }
  return injectExif(webp, { pack, author, emojis });
}

export function capabilities() {
  return {
    static: !!(sharp || canvasLib),
    animated: !!detectFfmpeg(),
  };
}
