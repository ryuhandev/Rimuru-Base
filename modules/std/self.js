/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 */

import { Role, RoleLevel } from "../../app/utils/roles.js";
import { setBotMode, getBotMode } from "./self_utils.js";

/** @type {import('../../app/manager/plugin.js').Plugin} */
export default {
  cmd: ["self"],
  cat: "system",
  tags: ["system"],
  desc: "Set bot to self or public mode",
  roles: [Role.OWNER],

  exec: async (c) => {
    const args = c.args?.toLowerCase();
    if (args === "on") {
      setBotMode("self");
      return await c.reply({ text: "Bot mode set to: *SELF* (Owner only)" });
    } else if (args === "off") {
      setBotMode("public");
      return await c.reply({ text: "Bot mode set to: *PUBLIC*" });
    } else {
      return await c.reply({ text: "Usage: *.self on* or *.self off*" });
    }
  },
};

/**
 * Middleware that enforces self mode.
 * Returns failure if the bot is in self mode and the sender has no role
 * above GUEST. Uses level comparison so owners/admins with a legacy GUEST
 * entry in their roles array are never incorrectly restricted.
 *
 * Import and use this in any plugin that needs explicit self-mode enforcement:
 *   import { midware as selfMidware } from "./self.js";
 *
 * @param {import('../../app/context.js').Ctx} c
 * @returns {Promise<{success: boolean, code: string, author: string, message?: string}>}
 */
export const midware = async (c) => {
  const mode = getBotMode();
  if (mode === "self") {
    const user = c.user();
    const userMaxLevel = user?.roles?.length
      ? Math.max(...user.roles.map((r) => RoleLevel[r] ?? 0))
      : 0;
    if (userMaxLevel <= RoleLevel[Role.GUEST]) {
      return {
        success: false,
        code: "self-mode",
        author: import.meta.url,
        message: "Bot is in self mode. Only registered users are allowed.",
      };
    }
  }
  return { success: true, code: "self-mode-ok", author: import.meta.url };
};
