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
 * Plain-text rich formatting helpers for bot replies.
 *
 * Replies are plain text (no emoji). Emphasis is rendered with Unicode
 * "Mathematical Sans-Serif Bold" code points so it survives WhatsApp's
 * lack of markdown. Money is rendered with the yen sign and two decimals,
 * large integers with comma separators.
 */

/**
 * Convert a single ASCII char to its sans-serif bold Unicode equivalent.
 * Leaves anything outside A-Z / a-z / 0-9 untouched.
 * @param {string} ch
 * @returns {string}
 */
function boldChar(ch) {
  const code = ch.codePointAt(0);
  if (code >= 0x41 && code <= 0x5a) return String.fromCodePoint(0x1d5d4 + (code - 0x41)); // A-Z
  if (code >= 0x61 && code <= 0x7a) return String.fromCodePoint(0x1d5ee + (code - 0x61)); // a-z
  if (code >= 0x30 && code <= 0x39) return String.fromCodePoint(0x1d7ec + (code - 0x30)); // 0-9
  return ch;
}

/**
 * Render text in Unicode sans-serif bold.
 * @param {string|number} str
 * @returns {string}
 */
export function bold(str) {
  return [...String(str)].map(boldChar).join("");
}

/**
 * Format a number with comma separators and exactly 2 decimals (no symbol).
 * @param {number} n
 * @returns {string}
 */
export function money(n) {
  return Number(n || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/**
 * Format a yen amount: yen sign + bold comma value with 2 decimals.
 * Example: yen(7.788) -> "¥𝟳.𝟳𝟵"
 * @param {number} n
 * @returns {string}
 */
export function yen(n) {
  return "¥" + bold(money(n));
}

/**
 * Format a large integer with comma separators, in bold.
 * Example: bnum(26027) -> "𝟮𝟲,𝟬𝟮𝟳"
 * @param {number} n
 * @returns {string}
 */
export function bnum(n) {
  return bold(Number(n || 0).toLocaleString("en-US"));
}

/**
 * Format a percentage with 2 decimals, in bold. Example: pct(7) -> "𝟳.𝟬𝟬%"
 * @param {number} n
 * @returns {string}
 */
export function pct(n) {
  return bold(Number(n || 0).toFixed(2)) + "%";
}
