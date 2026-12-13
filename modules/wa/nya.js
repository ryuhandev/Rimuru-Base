/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 */

/** @type {import('../../app/manager/plugin.js').Plugin} */
export default {
  cmd: "nya",
  cat: "whatsapp",
  tags: ["test"],
  desc: "Simple test command — bot will reply with '.nya'",
  exec: async (c) => {
    await c.reply(".nya", { quoted: c.event });
  },
};
