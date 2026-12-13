/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 *
 * Helpers teks untuk Smart AI: pemecah pesan panjang (aman untuk blok kode)
 * dan pendeteksi pilihan bernomor pada jawaban AI.
 */

/**
 * Pecah teks panjang jadi beberapa bagian, sambil menutup / membuka ulang
 * blok kode (```) agar formatting tidak rusak di tengah jalan.
 * @param {string} text
 * @param {number} [limit]
 * @returns {string[]}
 */
export function chunkText(text, limit = 3500) {
  const source = String(text ?? "");
  if (!source) return [""];
  if (source.length <= limit) return [source];

  const chunks = [];
  let buffer = [];
  let size = 0;
  let fence = null;

  const flush = () => {
    if (!buffer.length) return;
    let body = buffer.join("\n");
    if (fence) body += "\n```";
    chunks.push(body);
    buffer = fence ? [fence] : [];
    size = fence ? fence.length + 1 : 0;
  };

  for (const line of source.split("\n")) {
    if (size && size + line.length + 1 > limit) flush();
    buffer.push(line);
    size += line.length + 1;

    const match = line.match(/^\s*```(.*)$/);
    if (match) {
      if (fence) {
        fence = null;
      } else {
        fence = `\`\`\`${match[1]}`.trimEnd();
      }
    }
  }
  if (buffer.length) chunks.push(buffer.join("\n"));
  return chunks;
}

/**
 * Ambil blok pilihan bernomor terakhir (1. ..., 2. ...) dari jawaban AI,
 * hanya jika teksnya memang terdengar seperti pertanyaan / pilihan.
 * @param {string} text
 * @returns {Array<{ n: number, text: string }>}
 */
export function extractNumberedOptions(text) {
  const source = String(text ?? "");
  const lines = source.split("\n");

  let best = null;
  let current = [];

  const flush = () => {
    if (current.length >= 2 && current[0].n === 1) best = current;
    current = [];
  };

  for (const line of lines) {
    const match = line.match(/^\s*[*_~`>#-]*\s*(\d{1,2})[.)]\s+(.+?)\s*$/);
    if (match) {
      const n = Number(match[1]);
      const label = match[2].replace(/[*_~`]+/g, "").trim();
      if (label) {
        if (current.length && n !== current[current.length - 1].n + 1) flush();
        current.push({ n, text: label });
        continue;
      }
    }
    if (line.trim() === "") continue;
    flush();
  }
  flush();

  if (!best) return [];
  if (
    !/\?|pilih|choose|option|opsi|jawab|answer|yang mana|mau yang/i.test(source)
  ) {
    return [];
  }
  return best;
}
