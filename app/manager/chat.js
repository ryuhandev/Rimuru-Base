/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 */

import { jidNormalizedUser } from "baileys";
import { StoreJson } from "../database/store.js";

/**
 * @typedef {Object} Chat
 * @property {string} [jid]
 * @property {string} [lang]
 * @property {boolean} [welcome]
 * @property {Record<string, any>} [settings]
 * @property {boolean} [registered] the group may use the bot
 * @property {number|null} [registeredAt]
 * @property {string|null} [registeredBy] jid of the moderator/owner who ran `.c regis`
 * @property {boolean} [reported] the group was added through `.report`
 * @property {string|null} [reportedBy] jid of the account that ran `.report`
 * @property {number|null} [reportedAt]
 * @property {string|null} [inviteCode] invite code used by `.report`
 * @property {Record<string, boolean>} [reportSettings] which switches were accepted
 * @property {number} addedAt
 */

export class ChatManager {
  /**
   * @param {{saveName?: string}} options
   */
  constructor({ saveName = "chat.json" }) {
    this.storage = new StoreJson({
      saveName: saveName,
      autoSave: true,
      autoLoad: true,
    });
  }

  /**
   * Clear all chat data
   */
  clear() {
    this.storage?.clear();
  }

  /**
   * Get chat data
   * @param {string} jid
   * @returns {Chat|undefined}
   */
  getChat(jid) {
    jid = jidNormalizedUser(jid);
    if (!jid || jid === "") return;
    /** @type {Chat} */
    let chat = this.storage.get(jid);

    if (!chat) {
      chat = {
        jid: jid,
        lang: undefined,
        welcome: false,
        settings: {},
        addedAt: Date.now(),
      };
      this.storage.set(jid, chat);
    }
    return chat;
  }

  /**
   * Read a chat without creating it.
   *
   * `getChat()` writes a row on every read, which is fine for a chat that is
   * already in use but would fill `chat.json` with every group the bot merely
   * sees a message from. Registration checks use this instead.
   *
   * @param {string} jid
   * @returns {Chat|undefined}
   */
  peekChat(jid) {
    const id = jidNormalizedUser(jid);
    if (!id) return undefined;
    return this.storage.get(id);
  }

  /**
   * Has this group been registered with `.c regis`?
   * @param {string} jid
   * @returns {boolean}
   */
  isRegistered(jid) {
    return this.peekChat(jid)?.registered === true;
  }

  /**
   * @param {string} jid
   * @param {string} [by] jid of the actor
   * @returns {Chat}
   */
  registerChat(jid, by) {
    return this.updateChat(jid, {
      registered: true,
      registeredAt: Date.now(),
      registeredBy: by ?? null,
    });
  }

  /**
   * Record a group that came in through `.report`: the bot joined it, so it is
   * usable straight away and the owner can see where it came from.
   *
   * A reported group is not automatically a group the bot serves: `.report`
   * leaves the group again, and while the bot is not a member it must not
   * answer there. `register` is only set when the bot stays.
   *
   * @param {string} jid
   * @param {{by?: string, inviteCode?: string, settings?: Record<string, boolean>,
   *          subject?: string, register?: boolean}} data
   * @returns {Chat}
   */
  markReported(jid, data = {}) {
    const register = data.register === true;
    return this.updateChat(jid, {
      registered: register,
      registeredAt: register ? Date.now() : null,
      registeredBy: register ? (data.by ?? null) : null,
      reported: true,
      reportedBy: data.by ?? null,
      reportedAt: Date.now(),
      inviteCode: data.inviteCode ?? null,
      reportSettings: data.settings ?? {},
      subject: data.subject ?? undefined,
    });
  }

  /**
   * Groups that arrived through `.report`, newest first.
   * @returns {Chat[]}
   */
  reportedChats() {
    return Object.values(this.storage.data ?? {})
      .filter((chat) => chat?.reported === true)
      .sort((a, b) => (b.reportedAt ?? 0) - (a.reportedAt ?? 0));
  }

  /**
   * @param {string} jid
   * @returns {Chat}
   */
  unregisterChat(jid) {
    return this.updateChat(jid, {
      registered: false,
      registeredAt: null,
      registeredBy: null,
    });
  }

  /**
   * Every registered group, newest first.
   * @returns {Chat[]}
   */
  registeredChats() {
    return Object.values(this.storage.data ?? {})
      .filter((chat) => chat?.registered === true)
      .sort((a, b) => (b.registeredAt ?? 0) - (a.registeredAt ?? 0));
  }

  /**
   * @param {string} jid
   * @param {Chat} data
   * @returns {Chat}
   */
  updateChat(jid, data) {
    const id = jidNormalizedUser(jid);
    const chat = this.getChat(id);
    const updated = { ...chat, ...data };
    this.storage.set(id, updated);
    return updated;
  }
}
