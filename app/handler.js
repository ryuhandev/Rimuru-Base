/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 */

import { readdirSync, statSync } from "node:fs";
import { platform } from "node:os";
import { pathToFileURL } from "node:url";
import { getContentType, jidNormalizedUser, normalizeMessageContent, proto } from "baileys";
import { ChatManager } from "./manager/chat.js";
import { Events } from "./utils/constants.js";
import { Ctx } from "./context.js";
import { getFile } from "./utils/data.js";
import { Pen } from "./utils/logger.js";
import { Plugin } from "./manager/plugin.js";
import { Reason } from "./utils/reason.js";
import { StoreSQLite } from "./database/store.js";
import { delay, genHEX, hashCRC32, watchDir } from "./utils/tools.js";
import { UserManager } from "./manager/user.js";
import { EconomyManager } from "./manager/economy.js";
import { sessionManager } from "./manager/session.js";
import { getBotMode } from "../modules/std/self_utils.js";
import { isGhosted, stripDeviceMeta } from "./utils/spoof.js";
import { levelUpMessage } from "./utils/leveling.js";
import { processChatEvent } from "./utils/progression.js";
import { allowCommand, gateMessage } from "./utils/trust.js";
import { attachThumbnail } from "./utils/thumbnail.js";
import { prepareChatTheme } from "./utils/chat-theme.js";
import { PERMISSION_DENIED, roleOf } from "./utils/moderation.js";
import { checkAccess } from "./utils/access.js";

/**
 * @typedef {Object} HandlerOptions
 * @property {string} pluginDir
 * @property {Function} filter
 * @property {string[]} prefix
 * @property {import('./utils/logger.js').Pen} pen
 * @property {Map<string, import('baileys').GroupMetadata>} groupCache
 * @property {Map<string, import('baileys').Contact>} contactCache
 * @property {Map<string, number>} timerCache
 * @property {import('./database/store.js').StoreSQLite} [msgStore]
 * @property {import('./manager/user.js').UserManager} [userManager]
 * @property {import('./manager/chat.js').ChatManager} [chatManager]
 * @property {Object} [userManagerOptions]
 */

const NON_CONTENT_MESSAGE_TYPES = new Set([
  "messageContextInfo",
  "placeholderMessage",
  "protocolMessage",
  "senderKeyDistributionMessage",
]);

function hasRenderableContent(message) {
  if (!message || typeof message !== "object") return false;
  try {
    const content = normalizeMessageContent(message);
    const type = getContentType(content);
    if (!type || NON_CONTENT_MESSAGE_TYPES.has(type)) return false;
    if (type === "conversation") return Boolean(content.conversation);
    if (type === "extendedTextMessage") {
      return Boolean(content.extendedTextMessage?.text);
    }
    return true;
  } catch {
    return false;
  }
}

function recoveredMessageFromUpdate(handler, event) {
  const id = event?.key?.id;
  const message = event?.update?.message;
  if (!id || !message || typeof message !== "object") return null;
  if (!hasRenderableContent(message)) return null;

  let original;
  try {
    original = handler?.msgStore?.get?.(id);
  } catch {}
  if (hasRenderableContent(original?.message)) return null;

  return {
    ...original,
    key: { ...original?.key, ...event.key },
    message,
    messageTimestamp:
      event?.update?.messageTimestamp ??
      event?.messageTimestamp ??
      original?.messageTimestamp ??
      Math.floor(Date.now() / 1000),
    pushName: event?.pushName ?? original?.pushName,
    participant:
      event?.participant ?? original?.participant ?? event?.key?.participant,
    messageStubType: undefined,
    messageStubParameters: undefined,
  };
}

/**
 * Handler class for handling plugins
 */
export class Handler {
  /**
   * @param {HandlerOptions} opts
   */
  constructor({
    pluginDir,
    filter,
    prefix,
    pen,
    groupCache,
    contactCache,
    timerCache,
    msgStore,
    userManager,
    chatManager,
    userManagerOptions,
  }) {
    this.pluginDir = pluginDir ?? "../modules";

    /** @type {Function} */
    this.filter = filter;

    /** @type {import('./client.js').Rimuru|undefined} */
    this.client;

    /** @type {import('./utils/logger.js').Pen} */
    this.pen = pen ?? new Pen({ prefix: "hand" });

    /** @type {string[]} */
    this.prefix = Array.isArray(prefix) ? prefix : [".", "/"];

    /** @type {Map<string, import('./manager/plugin.js').Plugin>} */
    this.plugins = new Map();

    /** @type {boolean} */
    this.isReady = false;

    /** @type {Array<{file: string, error: string, at: string}>} */
    this.failedPlugins = [];

    /** @type {((info: {done: number, total: number, file: string, ok: boolean, finished?: boolean}) => void) | null} */
    this.onScanProgress = null;

    /** @type {number} */
    this.scanTotal = 0;

    /** @type {number} */
    this.scanDone = 0;

    /** @type {Map<string, {id: string, prefix?: string, cmd: string}>} */
    this.cmds = new Map();

    /** @type {Map<string, string>} */
    this.listens = new Map();

    /** @type {Map<string, import('baileys').GroupMetadata>} */
    this.groupCache = groupCache ?? new Map();

    /** @type {Map<string, import('baileys').Contact>} */
    this.contactCache = contactCache ?? new Map();

    /** @type {Map<string, number>} */
    this.timerCache = timerCache ?? new Map();

    /** @type {import('./database/store.js').StoreSQLite} */
    this.msgStore =
      msgStore ??
      new StoreSQLite({
        saveName: getFile("messages.sqlite"),
        tableName: "messages",
      });

    /** @type {Set<string>} */
    this.watchID = new Set();

    /** @type {string[]} */
    this.blockList = [];

    /** @type {Record<string, any>} */
    this.taskList = {};

    /** @type {import('./manager/user.js').UserManager} */
    this.userManager =
      userManager ??
      new UserManager({
        saveName: getFile("user_manager.json"),
        ...(userManagerOptions || {}),
      });

    this.economyManager = new EconomyManager(this.userManager);
    this.sessionManager = sessionManager;

    /** @type {Map<string, number>} */
    this.cooldowns = new Map();

    /** @type {import('./manager/chat.js').ChatManager} */
    this.chatManager =
      chatManager ??
      new ChatManager({ saveName: getFile("chat_manager.json") });

    /* Scan plugins on start */
    this.scanPlugin(this.pluginDir);

    /* Watch changes in pluginDir */
    this.watcher = watchDir(this.pluginDir, {
      onChange: async (loc) => {
        this.pen.Debug(`Plugin changed:`, loc);
        await this.loadFile(loc);
      },
      onAdd: async (loc) => {
        this.pen.Debug(`Plugin added:`, loc);
        await this.loadFile(loc);
      },
      onRemove: async (loc) => {
        this.pen.Debug(`Plugin removed:`, loc);
        const hash = hashCRC32(loc);
        await this.removeOn(hash);
      },
    });
  }

  /**
   * Wait until ready
   */
  async waitReady() {
    while (!this.isReady) {
      await delay(1000);
    }
  }

  /**
   * @param {string} id
   * @param {() => Promise<any>} fn
   * @returns {Promise<any>}
   */
  async runTask(id, fn) {
    if (this.taskList[id]) {
      this.pen.Debug(`Task ${id} is already running`);
      return this.taskList[id];
    }

    this.pen.Debug(`Task ${id} started`);
    const task = (async () => {
      try {
        return await fn();
      } catch (e) {
        this.pen.Error("run-task", `Task ${id} failed`, e);
      } finally {
        delete this.taskList[id];
      }
    })();

    this.taskList[id] = task;
    return task;
  }

  /**
   * Check whether given jid is blocked or not
   * @param {string} jid
   * @returns {boolean}
   */
  isBlocked(jid) {
    return this.blockList.includes(jidNormalizedUser(jid));
  }

  /**
   * Block / unblock given jid
   * @param {string} jid
   * @param {string} action
   * @returns {Promise<boolean | undefined>}
   */
  async updateBlock(jid, action) {
    try {
      await this.client?.sock?.updateBlockStatus(jid, action);
      switch (action) {
        case "block": {
          this.blockList.push(jidNormalizedUser(jid));
          break;
        }
        case "unblock": {
          this.blockList = this.blockList.filter(
            (x) => x !== jidNormalizedUser(jid),
          );
          break;
        }
      }
      return true;
    } catch (e) {
      this.pen.Error("update-block", e);
    }
  }

  /**
   * Set prefix for command plugins
   * @param {string[]} prefix
   */
  setPrefix(prefix) {
    if (!Array.isArray(prefix) || prefix?.length === 0) {
      return this.pen.Warn("Prefix must be an array larger than 0");
    }
    this.prefix = prefix;
    this.cmds.clear();
    for (const [id, plugin] of this.plugins) {
      if (!plugin.cmd) continue;
      this.genCMD(id, plugin);
    }
  }

  /**
   * Generate & registering command for given plugin
   * @param {string} id
   * @param {import('./manager/plugin.js').Plugin} plugin
   */
  genCMD(id, plugin) {
    if (plugin?.cmd) {
      /** @type {string[]} */
      let precmds = [];
      if (Array.isArray(plugin.cmd)) {
        precmds = plugin.cmd;
      } else if (typeof plugin.cmd === "string") {
        precmds = [plugin.cmd];
      }

      for (const precmd of precmds) {
        if (!precmd) continue;
        if (plugin.noPrefix) {
          this.cmds?.set(precmd.toLowerCase(), {
            id: id,
            cmd: precmd.toLowerCase(),
          });
        } else {
          if (this.prefix) {
            for (const pre of this.prefix) {
              this.cmds?.set(`${pre}${precmd.toLowerCase()}`, {
                id: id,
                prefix: pre,
                cmd: precmd.toLowerCase(),
              });
            }
          } else {
            this.cmds?.set(precmd.toLowerCase(), {
              id: id,
              cmd: precmd.toLowerCase(),
            });
          }
        }
      }
    }
  }

  /**
   * Add plugin to handler
   * @param {string} location
   * @param {import('./manager/plugin.js').PluginOpts[]} opts
   */
  async on(location, ...opts) {
    let i = 0;
    for (const opt of opts) {
      /* Check if plugin hasn't exec */
      if (!opt.exec) continue;

      const hash = hashCRC32(location);
      const plugin = new Plugin(opt);
      plugin.location = location;

      if (this.filter) {
        if (!this.filter(this, plugin)) continue;
      }

      const newid = `${hash}-${i}`;
      this.plugins.set(newid, plugin);

      /* Check if plugin has cmd, so it is a command plugin */
      if (plugin.cmd) {
        this.genCMD(newid, plugin);
      } else {
        this.listens.set(newid, newid);
      }

      i++;
    }
  }

  /**
   * Remove plugin by hash
   * @param {string} hash
   */
  async removeOn(hash) {
    try {
      const idsToRemove = [];
      for (const id of this.plugins.keys()) {
        if (id.startsWith(hash)) idsToRemove.push(id);
      }

      if (idsToRemove.length === 0) return;

      for (const id of idsToRemove) {
        this.plugins.delete(id);
        this.listens.delete(id);
      }

      for (const [cmd_key, val] of this.cmds) {
        if (val?.id?.startsWith(hash)) {
          this.cmds.delete(cmd_key);
        }
      }
    } catch (e) {
      this.pen.Error("remove-on", e);
    }
  }

  /**
   * Plugin scanner for given directory
   * @param {string} dir
   */
  /**
   * Collect plugin files recursively (boot scan).
   * @param {string} dir
   */
  collectPluginFiles(dir, out = []) {
    let files = [];
    try {
      files = readdirSync(dir);
    } catch (e) {
      this.pen.Error("scan-plugin", e);
      return out;
    }
    for (const file of files) {
      const loc = `${dir}/${file}`.replace("//", "/");
      try {
        if (statSync(loc)?.isDirectory() && !file?.startsWith(".")) {
          this.collectPluginFiles(loc, out);
          continue;
        }
      } catch (e) {
        this.pen.Error("scan-plugin-stat", e.message);
      }
      if (loc.endsWith(".js")) out.push(loc);
    }
    return out;
  }

  async scanPlugin(dir) {
    const files = this.collectPluginFiles(dir);
    this.scanTotal = files.length;
    this.scanDone = 0;
    this.failedPlugins = [];
    for (const loc of files) {
      const ok = await this.loadFile(loc);
      this.scanDone++;
      try {
        this.onScanProgress?.({
          done: this.scanDone,
          total: this.scanTotal,
          file: loc.split("/").pop(),
          ok,
        });
      } catch {}
    }
    this.isReady = true;
    try {
      this.onScanProgress?.({
        done: this.scanDone,
        total: this.scanTotal,
        file: "",
        ok: true,
        finished: true,
      });
    } catch {}
  }

  /**
   * Preload plugins before start
   * @param {...Function} callbacks
   */
  async preLoad(...callbacks) {
    if (!callbacks) return;

    for (const callback of callbacks) {
      try {
        await callback(this);
      } catch (e) {
        this.pen.Error("pre-load", e);
      }
    }
  }

  /**
   * Load plugin file from given location
   * @param {string} loc
   */
  async loadFile(loc) {
    if (loc.endsWith(".js")) {
      try {
        const hash = hashCRC32(loc);
        await this.removeOn(hash);

        /** @type {string} */
        const filename = loc.split("/").pop();
        if (
          filename &&
          (filename.startsWith("_") ||
            filename.startsWith(".") ||
            filename.endsWith(".test.js"))
        ) {
          if (!this.onScanProgress) this.pen.Debug("Skip:", loc);
          return true;
        }

        if (platform() === "win32") {
          loc = pathToFileURL(loc).href;
        }

        const loaded = await import(`${loc}?t=${Date.now()}`);
        let pre = 0;
        let def = 0;

        if (loaded.pre) {
          if (Array.isArray(loaded.pre)) {
            await this.preLoad(...loaded.pre);
            pre = loaded.pre.length;
          } else {
            await this.preLoad(loaded.pre);
            pre = 1;
          }
        }

        if (loaded.default) {
          if (Array.isArray(loaded.default)) {
            await this.on(loc, ...loaded.default);
            def = loaded.default.length;
          } else {
            await this.on(loc, loaded.default);
            def = 1;
          }
        }

        if (!this.onScanProgress) {
          const msgs = ["Loaded"];
          if (pre > 0) msgs.push(`${pre} pre`);
          if (def > 0) msgs.push(`${def} default`);
          msgs.push(loc);
          this.pen.Debug(...msgs);
        }
        return true;
      } catch (e) {
        this.failedPlugins = this.failedPlugins.filter((f) => f.file !== loc);
        const stack = String(e?.stack || "").split("\n");
        this.failedPlugins.push({
          file: loc,
          error: e?.message || String(e),
          at: (stack[1] || "").trim(),
        });
        if (!this.onScanProgress) this.pen.Error("load-file", loc, e?.message || e);
        return false;
      }
    }
    return true;
  }

  /**
   * Get command by pattern
   * @param {string} p
   * @returns {{id: string, prefix?: string, cmd: string, plugin:import('./manager/plugin.js').Plugin}|undefined}
   */
  getCMD(p) {
    if (!p) return;
    const data = this.cmds.get(p.toLowerCase());
    if (!data) return;
    const plugin = this.plugins.get(data.id);
    if (!plugin) return;
    return {
      id: data.id,
      prefix: data.prefix,
      cmd: data.cmd,
      plugin: plugin,
    };
  }

  /**
   * Check if given pattern is a command
   * @param {string} p
   * @returns {boolean}
   */
  isCMD(p) {
    if (!p) return false;
    return this.cmds.has(p.toLowerCase());
  }

  /**
   * Check if given context id is already exist in watchID
   * @param {import('./context.js').Ctx} ctx
   * @returns {boolean|undefined}
   */
  idExist(ctx) {
    if (this.watchID.has(ctx?.id) || !ctx.type) {
      return true;
    } else {
      if (this.watchID.size >= 100) {
        const firstId = this.watchID.values().next().value;
        this.watchID.delete(firstId);
      }
      this.watchID.add(ctx.id);
      return false;
    }
  }

  /**
   * Check if given context is safe to execute
   * @param {import('./context.js').Ctx} ctx
   * @returns {boolean|undefined}
   */
  isSafe(ctx) {
    const isAppend = ctx?.eventType === "append";
    const isPrekey = ctx?.type === "senderKeyDistributionMessage";
    const isUndefined =
      ctx?.type === "undefined" || typeof ctx?.type === "undefined";
    const idExist = isPrekey || isUndefined ? true : this.idExist(ctx);

    /* Messages typed from the bot's OWN phone are delivered as `append`
     * upserts (other people's arrive as `notify`). Blocking all appends meant
     * the bot ignored its own commands in private chats. Let fromMe appends
     * through — id de-dup (idExist) still prevents reprocessing, and the
     * 15s plugin timeout screens out stale history-sync appends. */
    const blockAppend = isAppend && !ctx?.fromMe;

    return !(blockAppend || isPrekey || isUndefined || idExist);
  }

  /**
   * Handle event and passed it to all plugins whether it is a command or a listener
   * @param {{event: any, eventType: ('notify'|'append'), eventName: import('./utils/constants.js').Events}} otps
   */
  async handle({ event, eventType, eventName }) {
    try {
      const ctx = new Ctx({
        handler: this,
        eventName: eventName,
        event: event,
        eventType: eventType,
      });

      await ctx.init();

      /* the socket may not have been ready when `attach` ran — learn our own
       * number as soon as any context exposes it, so it can never end up in
       * the user database */
      if (!this.userManager.botJid && ctx.me) {
        this.userManager.setBotJid(ctx.me);
      }

      if (
        eventName === Events.MESSAGES_UPSERT &&
        getBotMode() === "self" &&
        !(ctx.senderJid && this.userManager.isOwner(ctx.senderJid))
      ) {
        return;
      }

      /* Save message to SQL store for later retrieval/CRM */
      if (eventName === Events.MESSAGES_UPSERT && ctx.id) {
        this.msgStore.set(ctx.id, event);
      }

      await this.updateData(ctx);

      /* ── Access control: suspension + group registration ────────────────
       * Both rules are decided before anything else can happen, because an
       * unregistered group or a suspended account must not earn rewards,
       * must not create database rows and — except for `.status` and `.c` —
       * must not get an answer at all. */
      const access = await this.accessControl(ctx, eventName);
      if (access.blocked) return;

      /* Session Interception */
      if (eventName === Events.MESSAGES_UPSERT && ctx.sender && !ctx.fromMe) {
        const activeSession = this.sessionManager.getActiveSession(ctx.sender);
        if (activeSession) {
          // Sessions that MUST block commands (e.g. interactive games that use non-prefix input)
          // For now, daily and trade should NOT block commands as per user request.
          if (ctx.isCMD) {
            if (activeSession.type === 'game') {
              await ctx.reply("You are in a game session. Please finish it or type 'surrender'.");
              return;
            }
          }
        }
      }

      /* ── Passive progression ────────────────────────────────────────────
       * All the rules (which message types count, duplicate filtering, spam
       * bursts and the random drop) live in app/utils/progression.js so they
       * can be tested without a socket. Here we only react to a level up.
       * ------------------------------------------------------------------ */
      if (
        access.allowReward &&
        eventName === Events.MESSAGES_UPSERT &&
        ctx.senderJid &&
        !ctx.fromMe &&
        ctx.text
      ) {
        try {
          const result = processChatEvent({
            userManager: this.userManager,
            economyManager: this.economyManager,
            jid: ctx.senderJid,
            text: ctx.text,
            type: ctx.type,
            name: ctx.pushName,
          });

          if (result.levelUp) {
            const nick = this.userManager.getUser(ctx.senderJid)?.name || result.name;
            await ctx.reply(levelUpMessage(nick, result.newLevel), { quoted: ctx.event });
          }
        } catch (e) {
          this.pen.Error("progression", e);
        }
      }

      const allTasks = Array.from(this.listens.values()).map(async (lsid) => {
        /** @type {import('./manager/plugin.js').Plugin|undefined} */
        const listen = this.plugins.get(lsid);
        if (!listen) return;
        const ctxClone = ctx.clone();

        try {
          ctxClone.plugin = () => listen;

          /* Check rules and midware before exec */
          const reason = await listen.check(ctxClone);
          if (!reason?.success) {
            if (listen?.final) await listen.final(ctxClone, reason);
            return;
          }

          /* Execute */
          if (listen.exec) await listen.exec(ctxClone);
        } catch (e) {
          this.pen.Error("handle-listen", e);
          if (listen?.final)
            await listen.final(
              ctxClone,
              new Reason({
                success: false,
                code: "handle-listen-error",
                author: import.meta.url,
                message: e.message,
              }),
            );
        } finally {
          ctxClone.plugin = null;
        }
      });

      /* Handle commands */
      let cmdTask = null;
      if (ctx?.pattern && this.isSafe(ctx)) {
        const data = this.getCMD(ctx.pattern.toLowerCase());
        if (data) {
          /* ── Trust gate ────────────────────────────────────────────────
           * Below 40% only daily-style commands work; every other feature is
           * refused with an explanation instead of silently doing nothing. */
          const gateUser = this.userManager.getUser(ctx.senderJid);
          const gateRole = roleOf(this.userManager, ctx.senderJid);
          const gate = allowCommand(gateUser, {
            cmd: data.cmd,
            cat: data.plugin?.cat,
            isOwner: gateRole === "owner",
            isStaff: gateRole === "owner" || gateRole === "admin" || gateRole === "moderator",
          });
          if (!gate.allowed) {
            await ctx.reply(gateMessage(gate.trust));
            return;
          }

          // Cooldown check
          const now = Date.now();
          const cooldownKey = `${ctx.senderJid}:${data.cmd}`;
          const cooldownTime = data.plugin.cooldown || 3000; // Default 3s
          const lastUsed = this.cooldowns.get(cooldownKey) || 0;

          if (now - lastUsed < cooldownTime) {
              const remaining = cooldownTime - (now - lastUsed);
              await ctx.reply(`Please wait ${formatElapse(remaining, " ")} before using this command again.`);
              return;
          }
          this.cooldowns.set(cooldownKey, now);

          /**
           * Self-mode guard: 
           * If mode is 'self', ONLY OWNER can access any command.
           */
          const mode = getBotMode();
          let selfAllowed = true;
          
          const isOwner = this.userManager.isOwner(ctx.senderJid);
          
          if (mode === "self") {
            selfAllowed = isOwner;
          }

          if (selfAllowed) {
            cmdTask = (async () => {
              const ctxClone = ctx.clone();
              try {
                ctxClone.plugin = () => data.plugin;
                ctxClone.prefix = data.prefix;
                ctxClone.cmd = data.cmd;

                /* Check rules and midware before exec */
                const reason = await data?.plugin?.check(ctxClone);
                if (!reason?.success) {
                  if (data?.plugin?.final) {
                    await data?.plugin.final(ctxClone, reason);
                  } else if (
                    reason.code === "plugin-user-role-not-match" ||
                    reason.code === "plugin-user-empty-role"
                  ) {
                    /* a normal user poking at an admin command: say so instead
                     * of failing silently */
                    await ctxClone.reply(PERMISSION_DENIED);
                  }
                  return;
                }

                /* On-demand registration: the row is created only now, when a
                 * command has passed every check and is about to run. A wrong
                 * id, an unknown sub-command or a permission denial therefore
                 * leaves the database untouched. */
                this.userManager.getUser(ctxClone.senderJid, true);

                /* Exec */
                if (data?.plugin?.exec) {
                    await data?.plugin?.exec(ctxClone);
                    
                    // Increment command count
                    const user = this.userManager.getUser(ctxClone.senderJid, true);
                    if (user) {
                        user.stats.commands = (user.stats.commands || 0) + 1;
                        this.userManager.updateUser(ctxClone.senderJid, user);
                    }
                }
              } catch (e) {
                this.pen.Error("handle-command", ctxClone.pattern, e);
                if (data?.plugin?.final)
                  await data?.plugin?.final(
                    ctxClone,
                    new Reason({
                      success: false,
                      code: "handle-command-error",
                      author: import.meta.url,
                      message: e.message,
                    }),
                  );
              } finally {
                ctxClone.plugin = null;
              }
            })();
          }
        }
      }

      if (cmdTask) allTasks.push(cmdTask);
      await Promise.allSettled(allTasks);
    } catch (e) {
      this.pen.Error("handle", e);
    }
  }

  /**
   * Handle update data
   * @param {import('./context.js').Ctx} ctx
   */
  /**
   * Access gate (suspension + group registration). The rules themselves live
   * in `app/utils/access.js` so they can be tested without a socket; this
   * wrapper only sends the notice the gate asks for.
   *
   * @param {import('./context.js').Ctx} ctx
   * @param {import('./utils/constants.js').Events} eventName
   * @returns {Promise<{blocked: boolean, allowReward: boolean}>}
   */
  async accessControl(ctx, eventName) {
    const access = checkAccess({
      userManager: this.userManager,
      chatManager: this.chatManager,
      ctx,
      isMessage: eventName === Events.MESSAGES_UPSERT,
    });

    if (access.notice) {
      try {
        await ctx.reply(access.notice);
      } catch (e) {
        this.pen.Error("access-notice", e);
      }
    }

    return { blocked: access.blocked, allowReward: access.allowReward };
  }

  async updateData(ctx) {
    try {
      switch (ctx.eventName) {
        case Events.GROUPS_UPSERT:
        case Events.GROUP_PARTICIPANTS_UPDATE:
        case Events.GROUPS_UPDATE: {
          await this.updateGroupMetadata(ctx.chat, ctx);
          break;
        }

        case Events.CONTACTS_UPDATE:
        case Events.CONTACTS_UPSERT: {
          this.updateContact(ctx.sender, {
            id: ctx.sender,
            name: ctx.pushName,
          });
          break;
        }

        case Events.MESSAGES_UPSERT: {
          if (
            ctx?.fromMe &&
            !ctx?.edited &&
            ctx?.eventType !== "append" &&
            ctx?.type !== "senderKeyDistributionMessage"
          ) {
            this.updateTimer(ctx.chat, ctx.expiration, ctx.eventName);
          }
          break;
        }

        case Events.BLOCKLIST_SET:
        case Events.BLOCKLIST_UPDATE: {
          /** @type {{blocklist: string[], type: 'add' | 'remove'}} */
          const ev = ctx.event;
          switch (ev?.type) {
            case "add": {
              this.blockList.push(...(ev?.blocklist ?? []));
              break;
            }
            case "remove": {
              this.blockList = this.blockList.filter(
                (jid) => !ev?.blocklist?.includes(jid),
              );
              break;
            }
            default: {
              if (ctx.eventName === Events.BLOCKLIST_SET)
                this.blockList = ev.blocklist;
            }
          }

          this.blockList = [...new Set(this.blockList)];
          break;
        }

        case Events.CONNECTION_UPDATE: {
          if (ctx?.event?.isOnline) {
            await delay(3000);
            try {
              this.runTask("update-data-fetch-blocklist", async () => {
                this.blockList = await this.client?.sock.fetchBlocklist();
              });
            } catch (e) {
              this.pen.Error("update-data-fetch-blocklist", e);
            }
          }
          break;
        }
      }
    } catch (e) {
      this.pen.Error("update-data", e);
    }
  }

  /**
   * Attach client to handler & start listening for events
   * @param {import('./client.js').Rimuru} client
   */
  async attach(client) {
    this.pen.Debug("Attaching client");

    this.client = client;

    /* Trust no longer grows on a timer: it is earned by chatting and lost by
     * spamming, so a silent account cannot slowly climb back to 100. */

    /* the bot's own number must never be written into the user database */
    this.userManager.setBotJid(this.client?.sock?.user?.id);

    this.client.sock.ev.process(
      /** @param {import('baileys').BaileysEventMap} events */
      (events) => {
        for (const eventName of Object.keys(events)) {
          const update = events[eventName];
          switch (eventName) {
            case Events.CONNECTION_UPDATE: {
              const owner = this.client?.sock?.user;
              if (owner) {
                this.userManager?.addOwners(owner.id);
              }
              break;
            }
            case Events.MESSAGES_UPSERT: {
              for (const event of update?.messages ?? []) {
                this.handle({
                  eventName: eventName,
                  event: event,
                  eventType: update.type,
                }).catch((e) => {
                  this.pen.Error(eventName, e);
                });
              }
              break;
            }

            case Events.MESSAGES_UPDATE: {
              for (const event of update) {
                const recovered = recoveredMessageFromUpdate(this, event);
                this.handle({
                  eventName: recovered
                    ? Events.MESSAGES_UPSERT
                    : Events.MESSAGES_UPDATE,
                  event: recovered ?? event,
                  eventType: recovered ? "notify" : update.type,
                }).catch((e) => {
                  this.pen.Error(eventName, e);
                });
              }
              break;
            }

            case Events.CALL:
            case Events.MESSAGES_REACTION:
            case Events.CONTACTS_UPDATE:
            case Events.CONTACTS_UPSERT:
            case Events.GROUPS_UPSERT:
            case Events.GROUPS_UPDATE: {
              for (const event of update) {
                this.handle({
                  eventName: eventName,
                  event: event,
                  eventType: update.type,
                }).catch((e) => {
                  this.pen.Error(eventName, e);
                });
              }
              break;
            }

            case Events.GROUP_PARTICIPANTS_UPDATE:
            case Events.PRESENCE_UPDATE: {
              this.handle({
                eventName: eventName,
                event: update,
                eventType: update.type,
              }).catch((e) => {
                this.pen.Error(eventName, e);
              });
              break;
            }

            default: {
              if (Array.isArray(update)) {
                for (const event of update) {
                  this.handle({
                    eventName: eventName,
                    event: event,
                    eventType: update.type,
                  }).catch((e) => {
                    this.pen.Error(eventName, e);
                  });
                }
              } else {
                this.handle({
                  eventName: eventName,
                  event: update,
                  eventType: update.type,
                }).catch((e) => {
                  this.pen.Error(eventName, e);
                });
              }
            }
          }
        }
      },
    );
  }

  /**
   * Update group metadata by given jid
   * @param {string} jid
   * @param {import('./context.js').Ctx} ctx
   * @returns {Promise<import('baileys').GroupMetadata>}
   */
  async updateGroupMetadata(jid, ctx) {
    try {
      this.pen.Debug(
        "Updating group metadata",
        jid,
        ctx ? `via ${ctx.eventName} with action : ${ctx.action}` : "",
      );
      let data = this.groupCache.get(jid);
      let updated = false;

      if (data) {
        switch (ctx?.eventName) {
          case Events.GROUP_PARTICIPANTS_UPDATE: {
            const mentioned = (ctx?.mentionedJid || []).map((v) =>
              typeof v === "string" ? v : (v?.id || v?.jid || v?.lid || ""),
            );
            switch (ctx?.action) {
              case "add": {
                for (const add of mentioned) {
                  const part = { id: add, admin: null };
                  data.participants.push(part);
                  updated = !mentioned.some((jid) => jid.endsWith("@lid"));
                }
                break;
              }
              case "remove": {
                for (const rm of mentioned) {
                  const i = data.participants?.findIndex(
                    (part) =>
                      part.id === rm || part.lid === rm || part.jid === rm,
                  );
                  if (i !== -1) {
                    data.participants.splice(i, 1);
                    updated = true;
                  }
                }
                break;
              }
              case "promote": {
                data?.participants?.forEach((part) => {
                  if (
                    mentioned?.includes(part.id) ||
                    mentioned?.includes(part.lid)
                  ) {
                    part.admin = "admin";
                    updated = true;
                  }
                });
                break;
              }
              case "demote": {
                data?.participants?.forEach((part) => {
                  if (
                    mentioned?.includes(part.id) ||
                    mentioned?.includes(part.lid)
                  ) {
                    part.admin = null;
                    updated = true;
                  }
                });
                break;
              }
              case "modify": {
                break;
              }
              default:
                break;
            }
            break;
          }
          case Events.GROUPS_UPDATE: {
            const skip = ["author", "id"];
            for (const key in ctx?.event) {
              if (skip.includes(key)) continue;
              data[key] = ctx.event[key];
              updated = true;
            }
            break;
          }
        }
      }

      if (!updated) {
        try {
          data = await this.client.sock.groupMetadata(jid);
        } catch (e) {
          /* Handle forbidden access (e.g. bot kicked) gracefully */
          if (e?.data === 403 || e?.output?.statusCode === 403) {
            this.pen.Warn(`Access to group ${jid} is forbidden (403).`);
            this.groupCache.set(jid, {
              id: jid,
              subject: "Forbidden Group",
              participants: [],
            });
            return;
          }
          throw e;
        }
      }

      if (data) {
        /* partial metadata (forbidden group, add/remove patch) may arrive
         * without a participants array; dereferencing it here used to throw
         * and abort the whole event. */
        if (!Array.isArray(data.participants)) data.participants = [];
        data.size = data.participants.length;
        this.groupCache.set(jid, data);
        this.updateTimer(data.id, data.ephemeralDuration, ctx?.eventName);
        return data;
      }
    } catch (e) {
      this.pen.Error("update-group-metadata", jid, e);
    }
  }

  /**
   * Get message from store by id
   * @param {string} id
   * @returns {import('baileys').WAMessage | undefined}
   */
  getMessage(id) {
    return this.msgStore.get(id);
  }

  /**
   * Get message from store by quoted message info
   * @param {import('./context.js').Ctx} ctx
   * @returns {import('baileys').WAMessage | undefined}
   */
  getMessageByQuoted(ctx) {
    if (!ctx.stanzaId) return;
    return this.getMessage(ctx.stanzaId);
  }

  /**
   * Get group metadata by given jid
   * @param {string} jid
   * @returns {import('baileys').GroupMetadata|undefined}
   */
  getGroupMetadata(jid) {
    const data = this.groupCache.get(jid);
    if (!data)
      this.runTask(`get-group-metadata_${jid}`, async () => {
        try {
          await this.updateGroupMetadata(jid);
        } catch (e) {
          this.pen.Error("get-group-metadata", jid, e);
        }
      });
    return data;
  }

  /**
   * Update contact by given jid & data
   * @param {string} jid
   * @param {import('baileys').Contact} data
   */
  updateContact(jid, data) {
    try {
      if (data) this.contactCache.set(jid, data);
    } catch (e) {
      this.pen.Error("update-contact", e);
    }
  }

  /**
   * Get contact by given jid
   * @param {string} jid
   * @returns {import('baileys').Contact|undefined}
   */
  getContact(jid) {
    return this.contactCache.get(jid);
  }

  /**
   * Update timer by given jid & ephemeral
   * @param {string} jid
   * @param {number} ephemeral
   * @param {string} via
   */
  updateTimer(jid, ephemeral, via) {
    this.pen.Debug(
      "Updating ephemeral for",
      jid,
      "to",
      ephemeral,
      via ? `via ${via}` : "",
    );
    if (jid) {
      const data = this.timerCache.get(jid);
      if (data !== ephemeral) {
        if (!ephemeral) {
          this.timerCache.delete(jid);
        } else {
          this.timerCache.set(jid, ephemeral);
        }
      }
    }
  }

  /**
   * Get timer by given jid
   * @param {string} jid
   * @returns {number|undefined}
   */
  getTimer(jid) {
    return this.timerCache.get(jid);
  }

  /**
   * Get name by given jid
   * @param {string} jid
   * @returns {string|undefined}
   */
  getName(jid) {
    if (jid && typeof jid !== "string") jid = jid.id || jid.jid || jid.lid;
    jid = typeof jid === "string" ? jidNormalizedUser(jid) : "";
    if (!jid || jid === "") return null;

    if (jid.endsWith("@g.us")) {
      const data = this.getGroupMetadata(jid);
      return data?.subject;
    } else if (jid.endsWith("@s.whatsapp.net") || jid.endsWith("@lid")) {
      const data = this.getContact(jid);
      return data?.name;
    }

    /* TODO: Handle other types of jids
    else if (jid.endsWith('@newsletter')) { } 
    */

    return null;
  }

  /**
   * Send message to given jid
   * @param {string} jid
   * @param {import('baileys').AnyMessageContent} content
   * @param {import('baileys').MiscMessageGenerationOptions} [options]
   * @returns {Promise<import('baileys').proto.IWebMessageInfo|any>}
   */
  /**
   * Send message to given jid
   * @param {string} jid
   * @param {import('baileys').AnyMessageContent} content
   * @param {import('baileys').MiscMessageGenerationOptions & {raw?: boolean}} [options]
   * @returns {Promise<import('baileys').proto.IWebMessageInfo|any>}
   */
  async sendMessage(jid, content, options) {
    try {
      if (!content) throw new Error("content not provided");
      if (!options) options = {};

      /* Automatically wrap string as text message */
      if (typeof content === "string") content = { text: content };

      if (!options.messageId) options.messageId = genHEX(32).toUpperCase();

      /* Handle raw protobuf message */
      if (options.raw) {
        return await this.relayMessage(jid, content, options);
      }

      /* Group chat themes are a protocol message, not media — building them
       * here keeps `sendMessage(jid, { chatTheme })` working like a theme
       * helper instead of falling through to "Invalid media type". */
      if (content.chatTheme !== undefined) {
        const theme = await prepareChatTheme(
          this.client.sock,
          content.chatTheme,
          {
            logger: this.pen,
            options: options.options,
            mediaUploadTimeoutMs: options.mediaUploadTimeoutMs,
          },
        );
        return await this.relayMessage(jid, theme, {
          ...options,
          additionalAttributes: {
            ...(options.additionalAttributes ?? {}),
            type: "media",
          },
        });
      }

      const ephemeral = this.getTimer(jid);
      options.ephemeralExpiration = ephemeral;

      /* Per-chat device ghosting (.sd) */
      if (isGhosted(jid)) stripDeviceMeta(content);

      /* Baileys builds the WhatsApp preview with sharp/jimp, which this project
       * does not install — without this the image preview arrives blank. */
      try {
        await attachThumbnail(content, { logger: this.pen });
      } catch (e) {
        this.pen.Warn("send-message-thumbnail", e);
      }

      return await this.client.sock.sendMessage(jid, content, options);
    } catch (e) {
      this.pen.Error("send-message", e);
      /* Theme errors (upload/auth) are actionable, so let theme callers see
       * them instead of the usual silent drop. */
      if (content?.chatTheme !== undefined) throw e;
    }
    return;
  }

  /**
   * Relay message to given jid
   * @param {string} jid
   * @param {import('baileys').proto.IMessage} content
   * @param {import('baileys').MessageRelayOptions} options
   * @returns {Promise<string>}
   */
  async relayMessage(jid, content, options) {
    try {
      if (!content) throw new Error("content not provided");
      if (!options) options = {};

      if (!options.messageId) options.messageId = genHEX(32);

      const ephemeral = this.getTimer(jid);
      
      /* Ensure contextInfo has expiration if needed */
      const applyEphemeral = (msg) => {
        if (!msg || typeof msg !== "object") return;
        for (const key in msg) {
          if (!msg[key]) continue;
          if (typeof msg[key] === "object") {
            if (msg[key].contextInfo) {
                msg[key].contextInfo.expiration = ephemeral;
            } else if (key.endsWith("Message")) {
                msg[key].contextInfo = { expiration: ephemeral };
            }
          }
        }
      };

      applyEphemeral(content);

      /* Auto-normalize: JSON dumps carry string enums + base64 bytes.
       * fromObject restores wire-correct types so every relay renders.
       * Instances pass through untouched; on any error keep original. */
      try {
        if (content && !(content instanceof proto.Message)) {
          content = proto.Message.fromObject(structuredClone(content));
        }
      } catch {
        /* keep original content */
      }

      if (content?.conversation && ephemeral > 0) {
        content = {
          extendedTextMessage: {
            text: content.conversation,
            contextInfo: { expiration: ephemeral },
          },
        };
      }

      /* Support for interactive + legacy buttons via additionalNodes */
      const _bizMsg = content?.message || content;
      if ((_bizMsg?.interactiveMessage || _bizMsg?.buttonsMessage || content?.viewOnceMessage?.message?.interactiveMessage || content?.viewOnceMessageV2?.message?.interactiveMessage) && !options.additionalNodes) {
        options.additionalNodes = [
          {
            tag: "biz",
            attrs: {},
            content: [
              {
                tag: "interactive",
                attrs: {
                  type: "native_flow",
                  v: "1",
                },
                content: [
                  {
                    tag: "native_flow",
                    attrs: {
                      v: "9",
                      name: "mixed",
                    },
                  },
                ],
              },
            ],
          },
        ];
      }

      /* Per-chat device ghosting (.sd) */
      if (isGhosted(jid)) stripDeviceMeta(content);

      return await this.client.sock.relayMessage(jid, content, options);
    } catch (e) {
      this.pen.Error("relay-message", e);
    }
  }

  /**
   * Send file to given jid
   * @param {string} jid
   * @param {string} filePath
   * @param {{caption?: string, filename?: string}} opts
   */
  async sendFile(jid, filePath, opts) {
    if (!opts) opts = {};
    if (!opts.filename) opts.filename = filePath.split(/\\|\//gi).pop();

    return this.sendMessage(jid, {
      document: {
        file: filePath,
      },
      fileName: opts.filename,
      caption: opts.caption,
    });
  }

  /**
   * Send interactive message with native flow buttons
   * @param {string} jid
   * @param {import('baileys').proto.IInteractiveMessage} interactiveMessage
   * @param {import('baileys').MessageRelayOptions} options
   */
  async sendInteractiveMessage(jid, interactiveMessage, options) {
    return this.relayMessage(jid, { interactiveMessage }, options);
  }
}
