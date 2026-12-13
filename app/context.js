/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 */

import {
  downloadMediaMessage,
  getContentType,
  jidNormalizedUser,
  normalizeMessageContent,
  S_WHATSAPP_NET,
} from "baileys";
import minimist from "minimist";
import parseArgsStringToArgv from "string-argv";
import {
  canonicalJid,
  isLid,
  learnFromMetadata,
  normalizeJid,
  resolveIdentity,
} from "./utils/identity.js";
import { Events } from "./utils/constants.js";

const PHONE_REGEX = /(?:\+?([\d\s-]{5,16}))/g;

const JIDBy = {
  Participant: 0,
  Mentions: 1,
  Text: 2,
};

const skipMessageTypes = ["messageContextInfo"];

const TextExtractors = {
  conversation: (m) => m,
  extendedTextMessage: (m) => m.text,
  imageMessage: (m) => m.caption,
  videoMessage: (m) => m.caption,
  documentMessage: (m) => m.caption,
  buttonsResponseMessage: (m) => m.selectedButtonId,
  listResponseMessage: (m) => m.singleSelectReply?.selectedRowId,
  templateButtonReplyMessage: (m) => m.selectedId,
  nativeFlowResponseMessage: (m) => {
    const body = JSON.parse(m.paramsJson || "{}");
    return body.id || m.selectedDisplayText;
  },
  interactiveResponseMessage: (m) => {
    const body = JSON.parse(m.nativeFlowResponseMessage?.paramsJson || "{}");
    return body.id || m.nativeFlowResponseMessage?.selectedDisplayText;
  },
  buttonsMessage: (m) => m.contentText || m.caption,
  listMessage: (m) => m.description || m.footerText,
  templateMessage: (m) =>
    m.hydratedFourRowTemplate?.hydratedContentText ||
    m.hydratedTemplate?.hydratedContentText ||
    m.fourRowTemplate?.content ||
    m.contentText,
  interactiveMessage: (m) => m.body?.text,
  richResponseMessage: (m) =>
    m.submessages
      ?.map((s) => s.messageText)
      .filter(Boolean)
      .join("\n"),
};

/**
 * Extracts text content and context info from a message
 * @param {Partial<import('baileys').WAMessage>} m - Message object
 * @returns {{text: string, contextInfo: import('baileys').WAContextInfo | undefined, type: string, edited: boolean}}
 */
export function extractTextContext(m) {
  let resp = { text: "", contextInfo: undefined, type: "", edited: false };

  if (typeof m !== "object" || m === null) return resp;

  const content = normalizeMessageContent(m);
  if (!content) return resp;

  if (content.protocolMessage?.editedMessage) {
    resp = extractTextContext(content.protocolMessage.editedMessage);
    resp.edited = true;
    return resp;
  }

  const type = getContentType(content);
  if (!type) return resp;

  resp.type = type;
  const message = content[type];

  if (typeof message === "string") {
    resp.text = message;
  } else if (TextExtractors[type]) {
    resp.text = TextExtractors[type](message) || "";
  } else if (message?.text || message?.caption) {
    resp.text = message.text || message.caption || "";
  }

  resp.contextInfo = message?.contextInfo || content?.contextInfo;
  return resp;
}

/**
 * @class Ctx
 * @description Context parsed from a message
 */
export class Ctx {
  /**
   * @param {{handler: import('./handler.js').Handler, eventName: import('./utils/constants.js').Events, eventType: string, event: any}} opts
   */
  constructor({ handler, eventName, eventType, event }) {
    /** @returns {import('./handler.js').Handler} */
    this.handler = () => handler;

    /** @returns {import('baileys').WASocket} */
    this.sock = () => handler?.client?.sock;

    /** @type {import('./utils/constants.js').Events} */
    this.eventName = eventName;

    /** @type {import('baileys').WAMessage|undefined} */
    this.event = event;

    /** @type {string} */
    this.eventType = eventType;
  }

  async init() {
    /** @returns {import('./manager/plugin.js').Plugin|undefined} */
    this.plugin = () => null;

    /** @type {string} */
    this.prefix = "";

    /** @type {number} */
    this.timestamp = this.event?.messageTimestamp
      ? this.event.messageTimestamp * 1000
      : Date.now();

    /** @type {string} */
    this.me = jidNormalizedUser(this.handler()?.client?.sock?.user?.id);

    /** @type {string} */
    this.meLID = jidNormalizedUser(this.handler()?.client?.sock?.user?.lid);

    if (this.eventName === Events.GROUPS_UPDATE) {
      /** @type {string} */
      this.chat = this.event?.id;

      /** @type {string} */
      this.sender = this.event?.author;
    }

    if (this.eventName === Events.GROUP_PARTICIPANTS_UPDATE) {
      this.chat = this.event?.id;
      this.sender = this.event?.author;

      /** @type {string[]} */
      this.mentionedJid = this.event?.participants;

      /** @type {import('baileys').ParticipantAction} */
      this.action = this.event?.action;
    }

    if (this.eventName === Events.CONTACTS_UPDATE) {
      this.sender = this.event?.id;

      /** @type {string} */
      this.pushName = this.event?.notify;
    }

    if (this.eventName === Events.PRESENCE_UPDATE) {
      this.chat = this.event?.id;
      for (const jid of Object.keys(this.event?.presences)) {
        this.sender = jid;

        /** @type {import('baileys').WAPresence} */
        this.presence = this.event?.presences[jid].lastKnownPresence;
      }
    }

    if (this.event?.key) {
      /** @type {import('baileys').WAMessageKey} */
      this.key = this.event?.key;

      /** @type {string} */
      this.id = this.event?.key.id;

      /** @type {boolean} */
      this.fromMe = this.event?.key.fromMe;
      this.chat = this.event?.key.remoteJid;
      /* For self-sent messages in a 1:1 chat there is no `participant`, so the
       * fallback would otherwise be the *recipient* (remoteJid). Attribute the
       * message to the bot itself instead, so owner/self-mode gates and
       * `ctx.user()` resolve to the bot owner rather than the person we DM'd. */
      this.sender =
        this.event?.key.participant ||
        (this.fromMe ? this.me : this.chat);
    }

    if (this.event?.message) {
      /** @type {import('baileys').proto.Message} */
      this.message = this.event?.message;
      const ext = extractTextContext(this.event?.message);

      /** @type {boolean} */
      this.edited = ext.edited;

      /** @type {string} */
      this.type = ext.type;

      /** @type {string} */
      this.text = ext.text;

      /* parse text for command and args */
      this.parseText(ext.text);

      /** @type {import('baileys').WAContextInfo|undefined} */
      this.contextInfo = ext.contextInfo;

      /** @type {import('baileys').proto.IMessage|undefined} */
      this.quotedMessage = ext?.contextInfo?.quotedMessage;
      const qext = extractTextContext(this.quotedMessage);

      /** @type {string} */
      this.quotedText = qext.text;

      /** @type {string|any} */
      this.stanzaId = ext.contextInfo?.stanzaId;

      /** @type {string|any} */
      this.participant = ext.contextInfo?.participant;

      /** @type {string|any} */
      this.remoteJid = ext.contextInfo?.remoteJid;

      /** @type {string[]|any} */
      this.mentionedJid = ext.contextInfo?.mentionedJid;

      /** @type {number} */
      this.expiration = ext.contextInfo?.expiration;
    }

    if (this.eventType === "append") {
      /* Only override sender when the append actually carries a participant
       * (group history sync). For self-sent 1:1 messages participant is
       * undefined — keep the sender resolved from the key above. */
      const appendSender = jidNormalizedUser(this.event?.participant);
      if (appendSender) this.sender = appendSender;
    }

    if (this.event?.reaction) {
      this.text = this.event?.reaction.text;
      this.stanzaId = this.event?.reaction.key?.id;
      this.remoteJid = this.event?.reaction.key?.remoteJid;
      this.participant = this.event?.reaction.key?.participant;
    }

    if (this.eventName === Events.CALL) {
      this.chat = this.event?.groupJid ?? this.event?.chatId;
      this.sender = jidNormalizedUser(this.event?.from);
      this.id = this.event?.id;
      this.timestamp = this.event?.date * 1000;
      this.isGroup = this.event?.isGroup;

      /** @type {boolean} */
      this.isVideo = this.event?.isVideo;

      /** @type {string} */
      this.callStatus = this.event?.status;
    }

    this.pushName = this.event?.pushName ?? this.pushName;

    /** @type {string} */
    this.chatName = this.getName(this.chat) ?? this.chat;

    /** @type {string} */
    this.senderName = this.pushName ?? this.getName(this.sender) ?? this.sender;

    if (this.sender?.includes(":"))
      this.sender = jidNormalizedUser(this.sender);

    if (this.sender?.endsWith("@lid")) {
      this.fromMe = this.sender === this.meLID || this.fromMe;
    } else if (this.sender && this.sender === this.me) {
      this.fromMe = true;
    }

    if (this.participant) {
      /** @type {boolean} */
      this.mentionMe =
        this.participant === this.me || this.participant === this.meLID;
    }

    if (this.key) this.key.fromMe = this.fromMe;

    /** @type {boolean} */
    this.isGroup = this.chat?.endsWith("@g.us");

    /** @type {boolean} */
    this.isStatus = this.chat === "status@broadcast";

    if (this.isGroup) {
      const data = this.handler()?.getGroupMetadata(this.chat);
      if (data && Array.isArray(data?.participants)) {
        /** @type {'lid' | 'pn'} */
        this.addressingMode = data.addressingMode;

        const isAdminLike = (p) =>
          !!p &&
          (p.admin === "admin" ||
            p.admin === "superadmin" ||
            p.isAdmin === true ||
            p.isSuperAdmin === true);
        const matches = (part, jid) =>
          !!jid && (part.id === jid || part.jid === jid || part.lid === jid);

        const botPart = data?.participants?.find(
          (part) => matches(part, this.me) || matches(part, this.meLID),
        );
        this.isBotAdmin = isAdminLike(botPart);

        const part = data?.participants?.find((part) =>
          matches(part, this.sender),
        );

        /** @type {boolean} */
        this.isAdmin = isAdminLike(part);
      }
    }

    /* ── identity ────────────────────────────────────────────────────────
     * WhatsApp addresses group members by LID in newer groups. Everything the
     * bot keys on (owner list, database rows, `.whois`) is the phone-number
     * form, so both are resolved here once and kept on the context:
     *
     *   senderJid  canonical phone-number jid — what every command uses
     *   senderLid  the LID form, when this person has one
     *   senderRaw  exactly what WhatsApp put on the message
     */
    /** @type {string} */
    this.senderRaw = this.sender;
    /** @type {string} */
    this.senderLid = isLid(this.sender) ? normalizeJid(this.sender) : "";
    /** @type {string} */
    this.senderJid = this.sender;

    try {
      const metadata = this.isGroup
        ? this.handler()?.getGroupMetadata?.(this.chat)
        : undefined;
      if (metadata?.participants?.length) learnFromMetadata(metadata);

      const identity = await resolveIdentity(this.sender, {
        sock: this.sock(),
        metadata,
      });

      if (identity.resolved) {
        this.senderJid = identity.jid;
        this.senderLid = identity.lid || this.senderLid;

        /* make the merge available to the user database exactly once */
        if (identity.lid && identity.pn) {
          this.handler()?.userManager?.linkIdentity?.(identity.lid, identity.pn);
        }
      } else {
        this.senderJid = canonicalJid(this.sender) || this.sender;
      }
    } catch (e) {
      /* identity is best-effort: a lookup failure must never break a message */
      this.handler()?.pen?.Debug?.("identity-resolve", e);
    }

    /* the person being replied to / mentioned, in the same canonical form */
    /** @type {string} */
    this.participantJid = this.participant
      ? canonicalJid(this.participant) || this.participant
      : "";

    if (this.participant && isLid(this.participant) && !canonicalJid(this.participant)) {
      try {
        const metadata = this.isGroup
          ? this.handler()?.getGroupMetadata?.(this.chat)
          : undefined;
        const identity = await resolveIdentity(this.participant, {
          sock: this.sock(),
          metadata,
        });
        if (identity.resolved) {
          this.participantJid = identity.jid;
          if (identity.lid && identity.pn) {
            this.handler()?.userManager?.linkIdentity?.(identity.lid, identity.pn);
          }
        }
      } catch (e) {
        this.handler()?.pen?.Debug?.("identity-resolve-participant", e);
      }
    }

    /** @type {boolean} */
    this.isViewOnce =
      !this.type &&
      this.event?.messageStubParameters?.includes("Message absent from node");

    /** @returns {string} */
    this.user = () => this.handler().userManager?.getUser(this.senderJid);

    /** @returns {import('./manager/chat.js').Chat} */
    this.chatData = () => this.handler().chatManager?.getChat(this.chat);
  }

  /**
   * Clone the context object
   * @returns {Ctx}
   */
  clone() {
    const cloned = Object.create(Object.getPrototypeOf(this));
    Object.assign(cloned, this);
    return cloned;
  }

  /**
   * @param {string} jid
   * @returns {string}
   */
  getName(jid) {
    return this.handler()?.getName(jid);
  }

  /**
   * @param {string} jid
   * @param {import('baileys').AnyMessageContent} content
   * @param {import('baileys').MessageGenerationOptions} options
   * @returns {Promise<import('baileys').proto.WebMessageInfo>}
   */
  async sendMessage(jid, content, options) {
    return await this.handler()?.sendMessage(jid, content, options);
  }

  /**
   * @param {string} jid
   * @param {import('baileys').proto.IMessage} content
   * @param {import('baileys').MessageRelayOptions} options
   * @returns {Promise<string>}
   */
  async relayMessage(jid, content, options) {
    return await this.handler()?.relayMessage(jid, content, options);
  }

  /**
   * @param {import('baileys').AnyMessageContent} content
   * @param {import('baileys').MiscMessageGenerationOptions} options
   * @returns {Promise<import('baileys').proto.IWebMessageInfo>}
   */
  async reply(content, options) {
    if (!this.chat) throw new Error("chat jid not provided");
    return await this.sendMessage(this.chat, content, options);
  }

  /**
   * @param {import('baileys').proto.IMessage} content
   * @param {import('baileys').MessageRelayOptions} options
   * @returns {Promise<string>}
   */
  async replyRelay(content, options) {
    if (!this.chat) throw new Error("chat jid not provided");
    return await this.relayMessage(this.chat, content, options);
  }

  /**
   * @param {string} jid - JID to download media from
   * @param {string} emoji - Emoji to react with
   * @param {import('baileys').WAMessageKey} key - Message key to react to
   * @param {import('baileys').MessageGenerationOptions} [options] - Message options
   * @returns {Promise<import('baileys').proto.IWebMessageInfo>}
   */
  async reactIt(jid, emoji, key, options) {
    return await this.sendMessage(
      jid,
      { react: { text: emoji, key: key } },
      options,
    );
  }

  /**
   * @param {string} emoji - Emoji to react with
   * @param {import('baileys').WAMessageKey} key - Message key to react to
   * @returns {Promise<import('baileys').proto.IWebMessageInfo>}
   */
  async react(emoji, key) {
    return await this.reactIt(this.chat, emoji, key ?? this.key);
  }

  /**
   * @param {import('baileys').ChatModification} mods
   * @param {string} jid
   */
  async chatModify(mods, jid) {
    return await this.sock()?.chatModify(mods, jid);
  }

  /**
   * @param {import('baileys').proto.IMessageKey[]} keys
   * @returns {Promise<void>}
   */
  async readMessages(keys) {
    return await this.sock()?.readMessages(keys);
  }

  /**
   * @param {import('baileys').proto.IInteractiveMessage} content
   * @param {import('baileys').MessageRelayOptions} options
   * @returns {Promise<string>}
   */
  async sendInteractiveMessage(content, options) {
    if (!this.chat) throw new Error("chat jid not provided");
    return await this.handler()?.sendInteractiveMessage(
      this.chat,
      content,
      options,
    );
  }

  /**
   * @param {string} lid
   * @returns {Promise<string>}
   */
  async LIDToPN(lid) {
    /* a missing mapping store is normal on a fresh session; it must not throw
     * out of the constructor (that used to abort message handling entirely) */
    const identity = await resolveIdentity(lid, {
      sock: this.sock(),
      metadata: this.handler()?.getGroupMetadata?.(this.chat),
    });
    return identity.resolved ? identity.jid : canonicalJid(lid);
  }

  /**
   * @param {string} jid
   * @returns {Promise<string>}
   */
  async PNToLID(jid) {
    try {
      const mapping = this.sock()?.signalRepository?.lidMapping;
      if (mapping?.getLIDForPN) {
        return normalizeJid(await mapping.getLIDForPN(jid));
      }
    } catch {
      /* unknown mapping: fall through */
    }
    return "";
  }

  /**
   * @param {string} text - Text to parse
   */
  parseText(text) {
    this.text = text;

    /* Parsing cmd */
    if (text && text.length > 0) {
      const splitted = text.split(" ");
      /** @type {string} - With prefix */
      this.pattern = splitted[0];

      /** @type {string} - No prefixed */
      this.cmd = this.pattern?.slice(this.prefix?.length ?? 1);

      /** @type {string} */
      this.args = splitted.slice(1)?.join(" ");

      /** @type {boolean} */
      this.isCMD = this.handler()?.isCMD(this.pattern);

      /** @type {import('minimist').ParsedArgs} */
      this.argv = {};

      if (this.args && this.args?.length > 0) {
        try {
          this.argv = minimist(parseArgsStringToArgv(this.args));
        } catch {
          /* do nothing */
        }
      }
    }
  }

  /**
   * @param {string} jid
   * @param {string[]} participants
   * @param {import('baileys').ParticipantAction} action
   */
  async groupParticipantsUpdate(jid, participants, action) {
    return await this.sock()?.groupParticipantsUpdate(
      jid,
      participants,
      action,
    );
  }

  /**
   * @param {string} jid
   * @param {string} subject
   */
  async groupUpdateSubject(jid, subject) {
    return await this.sock()?.groupUpdateSubject(jid, subject);
  }

  /**
   * @param {string} jid
   * @param {string} description
   */
  async groupUpdateDescription(jid, description) {
    return await this.sock()?.groupUpdateDescription(jid, description);
  }

  /**
   * @param {string} jid
   */
  async groupInviteCode(jid) {
    return await this.sock()?.groupInviteCode(jid);
  }

  /**
   * @param {import('baileys').WAMessage} m
   * @param {'buffer' | 'stream'} output
   * @param {import('baileys').DownloadMediaOptions} options
   * @returns {Promise<import('fs').ReadStream | Buffer>}
   */
  async downloadIt(m, output, options) {
    if (!output || typeof output !== "string" || output.length === 0)
      output = "buffer";
    if (m?.message?.documentWithCaptionMessage)
      m = m.message.documentWithCaptionMessage;
    if (m?.message?.viewOnceMessage) m = m.message.viewOnceMessage;
    return downloadMediaMessage(m, output, options);
  }

  /**
   * @param {'buffer' | 'stream'} output
   * @param {import('baileys').DownloadMediaOptions} options
   * @returns {Promise<import('fs').ReadStream | Buffer>}
   */
  download(output, options) {
    return this.downloadIt({ message: this.message }, output, options);
  }

  /**
   * @param {'buffer' | 'stream'} output
   * @param {import('baileys').DownloadMediaOptions} options
   * @returns {Promise<import('fs').ReadStream | Buffer>}
   */
  downloadQuoted(output, options) {
    if (!this.quotedMessage) return;
    return this.downloadIt({ message: this.quotedMessage }, output, options);
  }

  /**
   * @param {...JIDBy} by
   * @returns {string[]}
   */
  parseJIDs(...by) {
    if (!by || by.length === 0)
      by = [JIDBy.Participant, JIDBy.Mentions, JIDBy.Text];

    const jids = [];

    if (by?.includes(JIDBy.Participant)) {
      if (this.participant) jids.push(this.participant);
    }
    if (by?.includes(JIDBy.Mentions)) {
      if (this.mentionedJid) jids.push(...this.mentionedJid);
    }

    if (by?.includes(JIDBy.Text)) {
      const uncat = this.argv?._?.join(" ") ?? "";
      const matches = uncat.matchAll(PHONE_REGEX);

      for (const match of matches) {
        const cleanNumber = match[1].replace(/[^\d]/g, "");
        if (cleanNumber.length > 6 && cleanNumber.length < 16) {
          const suffix =
            this.addressingMode === "lid" ? "@lid" : S_WHATSAPP_NET;
          jids.push(`${cleanNumber}${suffix}`);
        }
      }
    }

    /* remove duplicate in jids */
    return [...new Set(jids)];
  }
}
