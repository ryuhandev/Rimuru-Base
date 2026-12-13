/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 */

export default {
  /**
   * Phone number that will be used for the bot (e.g. 628xxx).
   * Only required for the 'otp' method. Leave empty to be asked at startup.
   */
  phone: "",

  /**
   * Connection method: 'otp' (pairing code) atau 'qr'.
   * Default 'otp': kode pairing 8 digit diminta lewat nomor di atas.
   */
  method: "otp",

  /**
   * Session directory or connection string
   */
  session: "session",

  /**
   * Default owners (JIDs atau nomor HP). Semua user di sini otomatis punya
   * role OWNER — boleh lebih dari satu (multi owner).
   *
   * Nomor boleh ditulis apa adanya seperti di HP (`0883…`, `0852…`, `+62…`)
   * atau dalam bentuk internasional (`62883…`); bot menormalkannya sendiri
   * ke `62…@s.whatsapp.net`, jadi jangan tulis `@s.whatsapp.net` manual.
   */
  owners: [],

  /**
   * Bot browser name
   */
  browser: "Rimuru Base",

  /**
   * Data directory for storing cache and json databases
   */
  dataDir: "data",

  /**
   * Plugin/Module directory
   */
  moduleDir: "modules",

  /**
   * Prefixes for commands
   */
  prefix: [".", "/"],

  /**
   * Reconnect on disconnect
   */
  retry: true,

  /**
   * Sticker settings
   */
  sticker: {
    pack: "Rimuru Base",
    author: "created by rimurumd",
  },
};
