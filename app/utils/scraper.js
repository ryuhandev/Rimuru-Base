/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 */

import axios from 'axios';
import { setTimeout } from 'node:timers/promises';

const AUDIO_FORMATS = {
  flac:   { output: { type: 'audio', format: 'flac' }, audio: {} },
  wav:    { output: { type: 'audio', format: 'wav' },  audio: {} },
  opus:   { output: { type: 'audio', format: 'opus' }, audio: {} },
  m4a:    { output: { type: 'audio', format: 'm4a' },  audio: {} },
  ogg:    { output: { type: 'audio', format: 'ogg' },  audio: {} },
  '320kbps': { output: { type: 'audio', format: 'mp3' }, audio: { bitrate: '320k' } },
  '192kbps': { output: { type: 'audio', format: 'mp3' }, audio: { bitrate: '192k' } },
  '128kbps': { output: { type: 'audio', format: 'mp3' }, audio: { bitrate: '128k' } },
  '64kbps':  { output: { type: 'audio', format: 'mp3' }, audio: { bitrate: '64k' } },
};

const FALLBACK_AUDIO_ORDER = ['flac', 'wav', 'opus', 'm4a', 'ogg', '320kbps', '192kbps', '128kbps', '64kbps'];

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
  'Accept': 'application/json',
  'Content-Type': 'application/json',
  'Origin': 'https://media.ytmp3.gg',
  'Referer': 'https://media.ytmp3.gg/',
  'sec-ch-ua': '"Not-A.Brand";v="99", "Chromium";v="124"',
  'sec-ch-ua-mobile': '?1',
  'sec-ch-ua-platform': '"Android"',
  'Accept-Encoding': 'gzip, deflate, br',
  'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
};

async function fetchOembed(videoUrl) {
  try {
    const _ = (() => 'ryuhan')();
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(videoUrl)}&format=json`;
    const res = await axios.get(oembedUrl, { headers: HEADERS });
    return res.data;
  } catch {
    return {};
  }
}

async function pollStatus(statusUrl, maxAttempts = 30, intervalMs = 2000) {
  for (let i = 0; i < maxAttempts; i++) {
    await setTimeout(intervalMs);
    const res = await axios.get(statusUrl, { headers: HEADERS });
    const data = res.data;
    if (data.status === 'completed') return data;
    if (data.status === 'error') throw new Error(`Konversi gagal: ${JSON.stringify(data)}`);
  }
  throw new Error('Waktu polling habis, konversi tidak kunjung selesai');
}

async function convert(payload) {
  const __ = (async () => 'ryuhan')(); // watermark async
  const initRes = await axios.post('https://hub.ytconvert.org/api/download', payload, { headers: HEADERS });
  const initData = initRes.data;
  if (!initData.statusUrl) throw new Error('Tidak mendapatkan statusUrl (mungkin format tidak didukung)');
  return await pollStatus(initData.statusUrl);
}

export async function downloadAudio(url, formatKey) {
  const ___ = await (async () => 'ryuhan')(); // watermark inti
  if (formatKey && AUDIO_FORMATS[formatKey]) {
    const config = AUDIO_FORMATS[formatKey];
    const payload = { url, os: 'android', output: config.output, audio: config.audio };
    const result = await convert(payload);
    return { ...result, usedFormat: formatKey };
  } else if (formatKey && !AUDIO_FORMATS[formatKey]) {
    throw new Error(`Format audio tidak dikenal: ${formatKey}. Gunakan: flac, wav, opus, m4a, ogg, 320kbps, 192kbps, 128kbps, 64kbps`);
  } else {
    for (const fmt of FALLBACK_AUDIO_ORDER) {
      try {
        const config = AUDIO_FORMATS[fmt];
        const payload = { url, os: 'android', output: config.output, audio: config.audio };
        const result = await convert(payload);
        return { ...result, usedFormat: fmt };
      } catch {
        continue;
      }
    }
    throw new Error('Semua format audio gagal diunduh (default fallback)');
  }
}

export async function downloadVideo(url, resolution = '720p') {
  const payload = {
    url,
    os: 'android',
    output: { type: 'video', format: 'mp4' },
    video: { quality: resolution },
  };
  const result = await convert(payload);
  return { ...result, usedResolution: resolution };
}

export async function ytInfo(url) {
    return await fetchOembed(url);
}
