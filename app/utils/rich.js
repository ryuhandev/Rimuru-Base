/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 */

/**
 * Creates an Instagram-style Reel Message using simplified itsliaaa format
 * @param {{title: string, videoUrl: string, thumbnailUrl: string, creator?: string}} reel 
 * @returns {import('baileys').AnyMessageContent}
 */
export function toReel(reel) {
  return {
    reels: {
      title: reel.title,
      videoUrl: reel.videoUrl,
      thumbnailUrl: reel.thumbnailUrl,
      creator: reel.creator || "RimuruMD",
      likesCount: 999,
      sharesCount: 100,
      viewCount: 5000,
    }
  };
}

/**
 * Parses markdown-like text into a Rich Response structure (Simplified)
 * @param {string} text 
 * @returns {import('baileys').AnyMessageContent}
 */
export function toRich(text) {
  return {
    richResponse: [
      { text: text }
    ]
  };
}
