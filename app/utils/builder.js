/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 *
 * Interactive message builders for Rimuru MD:
 *   - Button     : native_flow card (image/video/document header, quick_reply,
 *                  cta_url / cta_copy / cta_call / cta_reminder, single_select).
 *   - ButtonV2   : legacy buttonsMessage with a location header + thumbnail.
 *   - Carousel   : interactive carousel of Button.toCard() payloads.
 *   - AIRich     : Meta AI rich response (markdown text w/ inline links,
 *                  citations & latex; code; table; grid image; reels; sources;
 *                  plus Rimuru extras: addLatex/addMap/addDynamic/addInlineImage/
 *                  addPoll with GIF & poll auto-dispatch on send()).
 *
 * Core builder architecture is a port of the NIXCODE library v4.4 by Nixel
 * (wa.me/6282139672290), re-styled to match the Rimuru codebase. Constructors
 * accept either a Rimuru Ctx (preferred) or a raw baileys WASocket.
 */

import crypto from "node:crypto";
import zlib from "node:zlib";
import { PassThrough, Readable } from "node:stream";
import { createRequire } from "node:module";
import { generateWAMessageFromContent, prepareWAMessageMedia } from "baileys";
import ffmpeg from "fluent-ffmpeg";
import { generateThumbnail } from "./thumbnail.js";

const require = createRequire(import.meta.url);
let sharp = null;
try {
  sharp = require("sharp");
} catch {
  sharp = null;
}

export const VERSION = "4.6-rimuru";

/**
 * additionalNodes payload that makes WhatsApp render native_flow buttons.
 * @type {import('baileys').BinaryNode[]}
 */
const NATIVE_FLOW_NODES = [
  {
    tag: "biz",
    attrs: {},
    content: [
      {
        tag: "interactive",
        attrs: { type: "native_flow", v: "1" },
        content: [{ tag: "native_flow", attrs: { v: "9", name: "mixed" } }],
      },
    ],
  },
];

/**
 * Accepts a Rimuru Ctx (has `.sock()`) or a raw WASocket and returns the socket.
 * @param {import('baileys').WASocket | import('../context.js').Ctx} input
 * @returns {import('baileys').WASocket}
 */
function resolveSock(input) {
  if (!input) throw new Error("sock or ctx is required");
  if (typeof input.sock === "function") return input.sock();
  return input;
}

/**
 * Parse inline entities out of a markdown-ish string for AIRich.addText.
 * Supports three forms:
 *   - `[label](url)`            → trusted hyperlink (GenAIInlineLinkItem)
 *   - `[label](!url)`           → UNtrusted hyperlink (leading `!` strips trust)
 *   - `[](url)`                 → numbered citation  (GenAISearchCitationItem)
 *   - `[label|w|h|fh|pad]<url>` → latex image entity (GenAILatexItem); the
 *                                 url is a pre-rendered formula image.
 *
 * Returns the rewritten text (with `{{KEY}}…{{/KEY}}` placeholders), the raw
 * extracted entity list (`ie`), and the ready-to-embed `inline_entities`.
 *
 * @param {string} text
 * @param {{extract?: boolean, hyperlink?: boolean, citation?: boolean, latex?: boolean}} [opts]
 * @returns {{text: string, ie: Array<{type: 'hyperlink'|'citation'|'latex', ie: Record<string, any>}>, inline_entities: Array<Record<string, any>>}}
 */
function extractIE(
  text,
  { extract = true, hyperlink = true, citation = true, latex = true } = {},
) {
  if (!extract) return { text, ie: [], inline_entities: [] };

  /**
   * Turn a raw extracted entity into its GenAI inline-entity proto.
   * @param {'hyperlink'|'citation'|'latex'} type
   * @param {Record<string, any>} ie
   */
  const createIE = (type, ie) => {
    if (type === "hyperlink") {
      return {
        key: ie.key,
        metadata: {
          display_name: ie.text,
          is_trusted: ie.is_trusted,
          url: ie.url,
          __typename: "GenAIInlineLinkItem",
        },
      };
    }
    if (type === "citation") {
      return {
        key: ie.key,
        metadata: {
          reference_id: ie.reference_id,
          reference_url: ie.url,
          reference_title: ie.url,
          reference_display_name: ie.url,
          sources: [],
          __typename: "GenAISearchCitationItem",
        },
      };
    }
    /* latex */
    return {
      key: ie.key,
      metadata: {
        latex_expression: ie.text,
        latex_image: {
          url: ie.url,
          width: Number(ie.width) || 100,
          height: Number(ie.height) || 100,
        },
        font_height: Number(ie.fontHeight ?? ie.font_height) || 83.333333333333,
        padding: Number(ie.padding) || 15,
        __typename: "GenAILatexItem",
      },
    };
  };

  const ie = [];
  const inline_entities = [];
  const stack = [];
  let result = "";
  let last = 0;
  let citationIndex = 1;
  let hyperlinkIndex = 0;
  let latexIndex = 0;

  for (let i = 0; i < text.length; i++) {
    if (text[i] === "[" && text[i - 1] !== "\\") {
      stack.push(i);
    } else if (
      text[i] === "]" &&
      (text[i + 1] === "(" || text[i + 1] === "<")
    ) {
      const start = stack.pop();
      if (start == null) continue;

      const open = text[i + 1];
      const close = open === "(" ? ")" : ">";
      const type = open === "(" ? "link" : "latex";
      let end = i + 2;
      let depth = 1;
      while (end < text.length && depth) {
        if (text[end] === open && text[end - 1] !== "\\") depth++;
        else if (text[end] === close && text[end - 1] !== "\\") depth--;
        end++;
      }
      if (depth) continue;

      const raw = text.slice(start + 1, i).trim();
      let url = text.slice(i + 2, end - 1).trim();
      let key;
      let tag;
      let data;

      if (type === "latex") {
        if (!latex) continue;
        const [
          txt = "",
          width = null,
          height = null,
          fontHeight = null,
          padding = null,
        ] = raw.split("|");
        key = `IE_LATEX_${latexIndex++}`;
        tag = `{{${key}}}${txt || "image"}{{/${key}}}`;
        data = {
          type: "latex",
          ie: { key, text: txt, url, width, height, fontHeight, padding },
        };
      } else if (raw) {
        if (!hyperlink) continue;
        /* A leading `!` marks the link as untrusted (and is stripped). */
        const trusted = !url.startsWith("!");
        if (!trusted) url = url.slice(1);
        key = `IE_HYPERLINK_${hyperlinkIndex++}`;
        tag = `{{${key}}}${url}{{/${key}}}`;
        data = {
          type: "hyperlink",
          ie: { key, text: raw, url, is_trusted: trusted },
        };
      } else {
        if (!citation) continue;
        key = `IE_CITATION_${citationIndex - 1}`;
        tag = `{{${key}}}${url}{{/${key}}}`;
        data = {
          type: "citation",
          ie: { reference_id: citationIndex++, key, text: "", url },
        };
      }

      result += text.slice(last, start) + tag;
      last = end;
      ie.push(data);
      const entity = createIE(data.type, data.ie);
      if (entity) inline_entities.push(entity);
      i = end - 1;
    }
  }

  result += text.slice(last);
  return { text: result, ie, inline_entities };
}

/**
 * Deep-await a value: resolves promises nested inside arrays/objects so a
 * builder can stash unresolved media-upload promises in its sections and
 * flush them all at build() time.
 * @template T
 * @param {T} input
 * @returns {Promise<T>}
 */
async function waitAllPromises(input) {
  const isPromise = (v) => v && typeof v.then === "function";
  const isObject = (v) => v && typeof v === "object";

  const deep = async (v) => {
    if (isPromise(v)) return deep(await v);
    if (Array.isArray(v)) return Promise.all(v.map(deep));
    if (isObject(v)) {
      const entries = await Promise.all(
        Object.entries(v).map(async ([k, val]) => [k, await deep(val)]),
      );
      return Object.fromEntries(entries);
    }
    return v;
  };

  return deep(await input);
}

/**
 * Base builder shared by Button / ButtonV2 / Carousel.
 */
class BaseBuilder {
  constructor() {
    this._title = "";
    this._subtitle = "";
    this._body = "";
    this._footer = "";
    /** @type {import('baileys').WAContextInfo} */
    this._contextInfo = {};
    /** @type {Record<string, any>} */
    this._extraPayload = {};
  }

  /** @param {string} title */
  setTitle(title) {
    if (typeof title !== "string") throw new TypeError("Title must be a string");
    this._title = title;
    return this;
  }

  /** @param {string} subtitle */
  setSubtitle(subtitle) {
    if (typeof subtitle !== "string")
      throw new TypeError("Subtitle must be a string");
    this._subtitle = subtitle;
    return this;
  }

  /** @param {string} body */
  setBody(body) {
    if (typeof body !== "string") throw new TypeError("Body must be a string");
    this._body = body;
    return this;
  }

  /** @param {string} footer */
  setFooter(footer) {
    if (typeof footer !== "string")
      throw new TypeError("Footer must be a string");
    this._footer = footer;
    return this;
  }

  /** @param {import('baileys').WAContextInfo} obj */
  setContextInfo(obj) {
    if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
      throw new TypeError("ContextInfo must be a plain object");
    }
    this._contextInfo = obj;
    return this;
  }

  /** @param {Record<string, any>} obj - merged into the top-level message content */
  addPayload(obj) {
    if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
      throw new TypeError("Payload must be a plain object");
    }
    Object.assign(this._extraPayload, obj);
    return this;
  }

  /**
   * Resize a buffer to PNG with transparent letterboxing.
   * @param {Buffer} buffer
   * @param {number} x
   * @param {number} y
   * @param {'cover'|'contain'|'fill'|'inside'|'outside'} [fit='cover']
   * @returns {Promise<Buffer>}
   */
  static async resize(buffer, x, y, fit = "cover") {
    if (!sharp) return buffer;
    return await sharp(buffer)
      .resize(x, y, {
        fit,
        position: "center",
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .png()
      .toBuffer();
  }

  /**
   * Fetch a URL into a Buffer. With `{silent:true}` returns an empty buffer on
   * error instead of throwing.
   * @param {string} url
   * @param {RequestInit} [options]
   * @param {{silent?: boolean}} [config]
   * @returns {Promise<Buffer>}
   */
  static async fetchBuffer(url, options = {}, config = {}) {
    try {
      const response = await fetch(url, options);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (config.silent) return Buffer.alloc(0);
      throw error;
    }
  }
}

/**
 * Stateless media helpers shared across the builders. Most notably `toUrl` /
 * `resolveMedia` upload arbitrary media to the WhatsApp CDN (which serves
 * permanent, non-expiring URLs) by routing a throwaway `prepareWAMessageMedia`
 * call through a `@newsletter` jid.
 */
export class Toolkit {
  /**
   * @param {string} text
   * @param {{extract?: boolean, hyperlink?: boolean, citation?: boolean, latex?: boolean}} [opts]
   */
  static extractIE(text, opts = {}) {
    return extractIE(text, opts);
  }

  /** @returns {Promise<Buffer>} */
  static async resize(buffer, x, y, fit = "cover") {
    if (!sharp) return buffer;
    return await sharp(buffer)
      .resize(x, y, {
        fit,
        position: "center",
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .png()
      .toBuffer();
  }

  /** @template T @param {T} input @returns {Promise<T>} */
  static async waitAllPromises(input) {
    return await waitAllPromises(input);
  }

  /** @returns {Promise<Buffer>} */
  static async fetchBuffer(url, options = {}, { silent = true } = {}) {
    return BaseBuilder.fetchBuffer(url, options, { silent });
  }

  /**
   * Upload a url/buffer to the WhatsApp CDN and return the permanent media url.
   * @param {import('baileys').WASocket | import('../context.js').Ctx} client
   * @param {string|Buffer} path
   * @param {'image'|'video'|'audio'|'document'|'sticker'} [mediaType='document']
   * @returns {Promise<string|undefined>}
   */
  static async toUrl(client, path, mediaType = "document") {
    if (!path) throw new Error("Url or buffer needed");
    const sock = resolveSock(client);

    const media = await prepareWAMessageMedia(
      { [mediaType]: Buffer.isBuffer(path) ? path : { url: path } },
      { upload: sock.waUploadToServer, jid: "@newsletter" },
    );

    return Object.values(media)[0]?.url;
  }

  /**
   * Normalize a media input (url, WA url, buffer, or base64) into a url,
   * buffer, or base64 string. When `result === 'url'` and the input is a
   * buffer, it is uploaded to the WhatsApp CDN. Arrays are mapped element-wise.
   *
   * @param {import('baileys').WASocket | import('../context.js').Ctx} client
   * @param {string|Buffer|Array<string|Buffer>} media
   * @param {'image'|'video'|'audio'|'document'|'sticker'} [mediaType='image']
   * @param {{resolveUrl?: boolean, resolveWAUrl?: boolean, result?: 'url'|'buffer'|'base64', resize?: boolean, width?: number, height?: number}} [opts]
   * @returns {Promise<any>}
   */
  static async resolveMedia(
    client,
    media,
    mediaType = "image",
    {
      resolveUrl = false,
      resolveWAUrl = false,
      result = "url",
      resize = false,
      width = 300,
      height = 300,
    } = {},
  ) {
    const isUrl = (str) => /^https?:\/\/.+/i.test(str);
    const isWAUrl = (str) => /^https?:\/\/[^/]*\.whatsapp\.net\//i.test(str);

    if (Array.isArray(media)) {
      return Promise.all(
        media.map((item) =>
          Toolkit.resolveMedia(client, item, mediaType, {
            resolveUrl,
            resolveWAUrl,
            result,
            resize,
            width,
            height,
          }),
        ),
      );
    }

    const originalIsBuffer = Buffer.isBuffer(media);

    if (typeof media === "string" && isUrl(media)) {
      if (isWAUrl(media)) {
        if (resolveWAUrl) {
          media = await Toolkit.fetchBuffer(media);
        } else if (!resolveUrl) {
          if (result === "url") return media;
          media = await Toolkit.fetchBuffer(media);
        }
      } else if (!resolveUrl && result === "url") {
        return media;
      } else {
        media = await Toolkit.fetchBuffer(media);
      }
    }

    /* Non-url string → treat as base64 */
    if (typeof media === "string" && !isUrl(media)) {
      media = Buffer.from(media, "base64");
    }

    if (!Buffer.isBuffer(media) || !media.length) return;

    if (resize) media = await Toolkit.resize(media, width, height);

    if (result === "buffer") return media;
    if (result === "base64") return media.toString("base64");

    /* result === 'url' → upload buffer to WA CDN */
    return Toolkit.toUrl(client, media, mediaType);
  }

  /**
   * Read an mp4's duration (seconds) straight from the moov/mvhd atom — no
   * ffmpeg spawn. Returns 0 on any parse failure when `silent` (default).
   * @param {Buffer} buffer
   * @param {{silent?: boolean}} [opts]
   * @returns {number}
   */
  static getMp4Duration(buffer, { silent = true } = {}) {
    try {
      if (!Buffer.isBuffer(buffer) || buffer.length < 8) {
        if (silent) return 0;
        throw new Error("Invalid buffer");
      }

      let offset = 0;
      while (offset < buffer.length - 8) {
        const size = buffer.readUInt32BE(offset);
        if (size < 8 || offset + size > buffer.length) {
          if (silent) return 0;
          throw new Error("Invalid atom size");
        }

        const type = buffer.toString("ascii", offset + 4, offset + 8);
        if (type === "moov") {
          let moovOffset = offset + 8;
          const moovEnd = offset + size;
          while (moovOffset < moovEnd - 8) {
            const childSize = buffer.readUInt32BE(moovOffset);
            if (childSize < 8 || moovOffset + childSize > moovEnd) {
              if (silent) return 0;
              throw new Error("Invalid child atom size");
            }

            const childType = buffer.toString(
              "ascii",
              moovOffset + 4,
              moovOffset + 8,
            );
            if (childType === "mvhd") {
              const version = buffer.readUInt8(moovOffset + 8);
              if (version === 0) {
                const timescale = buffer.readUInt32BE(moovOffset + 20);
                const duration = buffer.readUInt32BE(moovOffset + 24);
                if (!timescale) {
                  if (silent) return 0;
                  throw new Error("Invalid timescale");
                }
                return duration / timescale;
              }
              if (version === 1) {
                const timescale = buffer.readUInt32BE(moovOffset + 32);
                const duration = Number(
                  buffer.readBigUInt64BE(moovOffset + 36),
                );
                if (!timescale) {
                  if (silent) return 0;
                  throw new Error("Invalid timescale");
                }
                return duration / timescale;
              }
            }
            moovOffset += childSize;
          }
        }
        offset += size;
      }

      if (silent) return 0;
      throw new Error("No mvhd found!");
    } catch (err) {
      if (silent) return 0;
      throw err;
    }
  }

  /**
   * Grab a single preview frame from an mp4 buffer via ffmpeg. Defaults to a
   * frame at 20% of the duration (capped at 10s). Returns an empty buffer (or
   * empty string for base64) on failure when `silent` (default).
   *
   * @param {Buffer} videoBuffer
   * @param {{time?: number, result?: 'buffer'|'base64', resize?: boolean, width?: number, height?: number, silent?: boolean}} [opts]
   * @returns {Promise<Buffer|string>}
   */
  static getMp4Preview(
    videoBuffer,
    {
      time,
      result = "buffer",
      resize = true,
      width = 300,
      height = 300,
      silent = true,
    } = {},
  ) {
    return new Promise((resolve, reject) => {
      const fail = (err) => {
        if (silent) return resolve(result === "base64" ? "" : Buffer.alloc(0));
        return reject(err);
      };

      try {
        if (!Buffer.isBuffer(videoBuffer) || !videoBuffer.length) {
          return fail(new Error("videoBuffer is invalid or empty"));
        }

        const inputStream = new Readable({ read() {} });
        inputStream.push(videoBuffer);
        inputStream.push(null);

        const outputStream = new PassThrough();
        const chunks = [];

        outputStream.on("data", (chunk) => chunks.push(chunk));
        outputStream.on("end", async () => {
          try {
            let output = Buffer.concat(chunks);
            if (!output.length) {
              return fail(new Error("Empty output — check format or timestamp"));
            }
            if (resize) output = await Toolkit.resize(output, width, height);
            return resolve(result === "base64" ? output.toString("base64") : output);
          } catch (err) {
            return fail(err);
          }
        });
        outputStream.on("error", fail);

        time ??= Math.min(Toolkit.getMp4Duration(videoBuffer) * 0.2, 10);

        ffmpeg(inputStream)
          .outputOptions([`-ss ${time}`, "-vframes 1", "-vcodec png", "-f image2pipe"])
          .on("error", (err) => fail(new Error(`ffmpeg error: ${err.message}`)))
          .pipe(outputStream, { end: true });
      } catch (err) {
        return fail(err);
      }
    });
  }
}

/**
 * Native-flow interactive card builder. Use `.toCard()` to embed inside a
 * Carousel, or `.send(jid)` to ship it directly.
 */
export class Button extends BaseBuilder {
  /**
   * @param {import('baileys').WASocket | import('../context.js').Ctx} client
   */
  constructor(client) {
    super();
    this._sock = resolveSock(client);

    /** @type {Array<{name:string, buttonParamsJson:string}>} */
    this._buttons = [];

    /** @type {import('baileys').AnyMessageContent | undefined} */
    this._data = undefined;

    /** @type {Buffer | string | undefined} thumbnail source (url or buffer) */
    this._thumb = undefined;

    /** @type {import('baileys').proto.Message.ILocationMessage | undefined} */
    this._location = undefined;

    /** @type {boolean} */
    this._viewOnce = false;

    this._currentSelectionIndex = -1;
    this._currentSectionIndex = -1;

    /** @type {Record<string, any>} */
    this._params = {};
  }

  /**
   * Attach a location header (combos nicely with catalog/native_flow buttons).
   * Pass coordinates, or call with no args for a 0,0 placeholder pin.
   * @param {{latitude?: number, longitude?: number, name?: string, address?: string}} [loc]
   */
  setLocation({ latitude = 0, longitude = 0, name = "", address = "" } = {}) {
    this._location = {
      degreesLatitude: latitude,
      degreesLongitude: longitude,
      name: name || this._title,
      address: address || this._subtitle,
    };
    return this;
  }

  /**
   * Toggle view-once on the interactive message.
   * @param {boolean} [on=true]
   */
  setViewOnce(on = true) {
    this._viewOnce = !!on;
    return this;
  }

  /**
   * Attach a small jpegThumbnail directly in the header (no full media upload).
   * Renders the card with an image preview while keeping the message a plain
   * interactiveMessage. Accepts a URL or a Buffer; resized to 300x300 PNG.
   * Differs from setImage(), which uploads full media via WhatsApp servers.
   * @param {string|Buffer} path
   */
  setThumbnail(path) {
    if (!path) throw new Error("Url or buffer needed");
    this._thumb = path;
    return this;
  }

  /**
   * @param {string|Buffer} path
   * @param {Record<string, any>} [options]
   */
  setVideo(path, options = {}) {
    if (!path) throw new Error("Url or buffer needed");
    this._data = Buffer.isBuffer(path)
      ? { video: path, ...options }
      : { video: { url: path }, ...options };
    return this;
  }

  /**
   * @param {string|Buffer} path
   * @param {Record<string, any>} [options]
   */
  setImage(path, options = {}) {
    if (!path) throw new Error("Url or buffer needed");
    this._data = Buffer.isBuffer(path)
      ? { image: path, ...options }
      : { image: { url: path }, ...options };
    return this;
  }

  /**
   * @param {string|Buffer} path
   * @param {Record<string, any>} [options]
   */
  setDocument(path, options = {}) {
    if (!path) throw new Error("Url or buffer needed");
    this._data = Buffer.isBuffer(path)
      ? { document: path, ...options }
      : { document: { url: path }, ...options };
    return this;
  }

  /** @param {import('baileys').AnyMessageContent} obj */
  setMedia(obj) {
    if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
      throw new TypeError("Media must be a plain object");
    }
    this._data = obj;
    return this;
  }

  clearButtons() {
    this._buttons = [];
    this._currentSelectionIndex = -1;
    this._currentSectionIndex = -1;
    return this;
  }

  /** @param {Record<string, any>} obj */
  setParams(obj) {
    this._params = obj;
    return this;
  }

  /**
   * Push a raw native_flow button entry.
   * @param {string} name
   * @param {string|Record<string, any>} params
   */
  addButton(name, params) {
    this._buttons.push({
      name,
      buttonParamsJson:
        typeof params === "string" ? params : JSON.stringify(params),
    });
    return this;
  }

  /**
   * Append a row to the current section of the current single_select.
   * Requires `addSelection()` and `makeSection()` to have been called first.
   */
  makeRow(header = "", title = "", description = "", id = "") {
    if (this._currentSelectionIndex === -1 || this._currentSectionIndex === -1) {
      throw new Error("You need to create a selection and a section first");
    }
    const buttonParams = JSON.parse(
      this._buttons[this._currentSelectionIndex].buttonParamsJson,
    );
    buttonParams.sections[this._currentSectionIndex].rows.push({
      header,
      title,
      description,
      id,
    });
    this._buttons[this._currentSelectionIndex].buttonParamsJson =
      JSON.stringify(buttonParams);
    return this;
  }

  /**
   * Start a new section inside the current single_select.
   */
  makeSection(title = "", highlight_label = "") {
    if (this._currentSelectionIndex === -1) {
      throw new Error("You need to create a selection first");
    }
    const buttonParams = JSON.parse(
      this._buttons[this._currentSelectionIndex].buttonParamsJson,
    );
    buttonParams.sections.push({ title, highlight_label, rows: [] });
    this._currentSectionIndex = buttonParams.sections.length - 1;
    this._buttons[this._currentSelectionIndex].buttonParamsJson =
      JSON.stringify(buttonParams);
    return this;
  }

  /** Backward-compatible alias of {@link makeSection}. */
  makeSections(title = "", highlight_label = "") {
    return this.makeSection(title, highlight_label);
  }

  /**
   * Start a new single_select dropdown.
   * @param {string} title
   * @param {Record<string, any>} [options]
   */
  addSelection(title, options = {}) {
    this._buttons.push({
      ...options,
      name: "single_select",
      buttonParamsJson: JSON.stringify({ title, sections: [] }),
    });
    this._currentSelectionIndex = this._buttons.length - 1;
    this._currentSectionIndex = -1;
    return this;
  }

  addReply(display_text = "", id = crypto.randomUUID(), options = {}) {
    this._buttons.push({
      name: "quick_reply",
      buttonParamsJson: JSON.stringify({ display_text, id, ...options }),
    });
    return this;
  }

  addCall(display_text = "", id = crypto.randomUUID(), options = {}) {
    this._buttons.push({
      name: "cta_call",
      buttonParamsJson: JSON.stringify({ display_text, id, ...options }),
    });
    return this;
  }

  addReminder(display_text = "", id = crypto.randomUUID(), options = {}) {
    this._buttons.push({
      name: "cta_reminder",
      buttonParamsJson: JSON.stringify({ display_text, id, ...options }),
    });
    return this;
  }

  addCancelReminder(display_text = "", id = crypto.randomUUID(), options = {}) {
    this._buttons.push({
      name: "cta_cancel_reminder",
      buttonParamsJson: JSON.stringify({ display_text, id, ...options }),
    });
    return this;
  }

  addAddress(display_text = "", id = crypto.randomUUID(), options = {}) {
    this._buttons.push({
      name: "address_message",
      buttonParamsJson: JSON.stringify({ display_text, id, ...options }),
    });
    return this;
  }

  addLocation(options = {}) {
    this._buttons.push({
      name: "send_location",
      buttonParamsJson: JSON.stringify(options),
    });
    return this;
  }

  addUrl(display_text = "", url = "", webview_interaction = false, options = {}) {
    this._buttons.push({
      name: "cta_url",
      buttonParamsJson: JSON.stringify({
        display_text,
        url,
        webview_interaction,
        ...options,
      }),
    });
    return this;
  }

  addCopy(display_text = "", copy_code = "", options = {}) {
    this._buttons.push({
      name: "cta_copy",
      buttonParamsJson: JSON.stringify({ display_text, copy_code, ...options }),
    });
    return this;
  }

  /* ─────────────────────── unique / business buttons ─────────────────────── */

  /**
   * Open the connected WhatsApp Business catalog.
   * Pair with `send(jid, { additionalNodes: Button.bizNode("catalog_message") })`.
   * @param {string} [businessJid] - the catalog owner jid (defaults to bot self)
   * @param {Record<string, any>} [options]
   */
  addCatalog(businessJid = "", options = {}) {
    this._buttons.push({
      name: "catalog_message",
      buttonParamsJson: JSON.stringify(
        businessJid ? { business_jid: businessJid, ...options } : { ...options },
      ),
    });
    return this;
  }

  /**
   * Multi-Product Message — show a curated grid of catalog products.
   * @param {{header?:string, body?:string, products?: Array<{product_id:string}>, business_jid?:string}} params
   * @param {Record<string, any>} [options]
   */
  addMPM(params = {}, options = {}) {
    this._buttons.push({
      name: "mpm",
      buttonParamsJson: JSON.stringify({ ...params, ...options }),
    });
    return this;
  }

  /**
   * Single product card from the catalog.
   * @param {string} productId
   * @param {string} [businessJid]
   * @param {Record<string, any>} [options]
   */
  addProduct(productId = "", businessJid = "", options = {}) {
    this._buttons.push({
      name: "product_message",
      buttonParamsJson: JSON.stringify({
        product_id: productId,
        business_jid: businessJid,
        ...options,
      }),
    });
    return this;
  }

  /**
   * Open a WhatsApp Flow (interactive multi-step form).
   * @param {{flow_cta?:string, flow_id?:string, flow_token?:string, flow_action?:string, flow_message_version?:string, flow_action_payload?:object, mode?:'published'|'draft'}} params
   * @param {Record<string, any>} [options]
   */
  addFlow(params = {}, options = {}) {
    this._buttons.push({
      name: "flow",
      buttonParamsJson: JSON.stringify({
        flow_message_version: "3",
        flow_cta: params.flow_cta || "Open",
        flow_action: params.flow_action || "navigate",
        mode: params.mode || "published",
        ...params,
        ...options,
      }),
    });
    return this;
  }

  /**
   * Open an in-app webview (full-screen browser inside WhatsApp).
   * @param {string} display_text
   * @param {string} url
   * @param {Record<string, any>} [options]
   */
  addWebview(display_text = "", url = "", options = {}) {
    this._buttons.push({
      name: "open_webview",
      buttonParamsJson: JSON.stringify({
        display_text,
        url,
        webview_presentation: options.presentation || "full",
        ...options,
      }),
    });
    return this;
  }

  /**
   * Payment review-and-pay button (order checkout flow).
   * @param {Record<string, any>} params
   * @param {Record<string, any>} [options]
   */
  addReviewAndPay(params = {}, options = {}) {
    this._buttons.push({
      name: "review_and_pay",
      buttonParamsJson: JSON.stringify({ ...params, ...options }),
    });
    return this;
  }

  /**
   * Review-order button (pre-checkout summary).
   * @param {Record<string, any>} params
   * @param {Record<string, any>} [options]
   */
  addReviewOrder(params = {}, options = {}) {
    this._buttons.push({
      name: "review_order",
      buttonParamsJson: JSON.stringify({ ...params, ...options }),
    });
    return this;
  }

  /**
   * Payment-info button (shows merchant payment details).
   * @param {Record<string, any>} params
   * @param {Record<string, any>} [options]
   */
  addPaymentInfo(params = {}, options = {}) {
    this._buttons.push({
      name: "payment_info",
      buttonParamsJson: JSON.stringify({ ...params, ...options }),
    });
    return this;
  }

  /**
   * Voice/Video call CTA (`name: "cta_voip"`).
   * @param {string} display_text
   * @param {{video?: boolean}} [opts]
   * @param {Record<string, any>} [options]
   */
  addVoip(display_text = "", { video = false } = {}, options = {}) {
    this._buttons.push({
      name: "cta_voip",
      buttonParamsJson: JSON.stringify({ display_text, video, ...options }),
    });
    return this;
  }

  /**
   * Generic native_flow button escape hatch — pass any documented `name` plus
   * its params object. Equivalent to {@link addButton} but clearer at the call
   * site for exotic flows.
   * @param {string} name
   * @param {Record<string, any>} [params]
   */
  addNative(name, params = {}) {
    return this.addButton(name, params);
  }

  /**
   * Build the `additionalNodes` biz node for a specific native_flow `name`.
   * Use when WhatsApp requires the flow name echoed in the relay node
   * (e.g. `catalog_message`, `payment_info`, `review_and_pay`).
   * @param {string} name
   * @returns {import('baileys').BinaryNode[]}
   */
  static bizNode(name) {
    return [{ tag: "biz", attrs: { native_flow_name: name } }];
  }

  /** Reference list for `setParams()`. */
  static paramsList = {
    limited_time_offer: {
      text: "string",
      url: "string",
      copy_code: "string",
      expiration_time: "number",
    },
    bottom_sheet: {
      in_thread_buttons_limit: "number",
      divider_indices: ["number"],
      list_title: "string",
      button_title: "string",
    },
    tap_target_configuration: {
      title: "string",
      description: "string",
      canonical_url: "string",
      domain: "string",
      buttonIndex: "number",
    },
  };

  /**
   * Build a single interactiveMessage card. Used by Carousel.addCard().
   * @returns {Promise<import('baileys').proto.IInteractiveMessage>}
   */
  async toCard() {
    const hasMedia = !!this._data || !!this._location || !!this._thumb;

    let jpegThumbnail;
    if (this._thumb) {
      const raw = Buffer.isBuffer(this._thumb)
        ? this._thumb
        : await BaseBuilder.fetchBuffer(this._thumb, {}, { silent: true });
      if (raw && raw.length) {
        /* sharp when installed (300px cover), @napi-rs/canvas otherwise */
        jpegThumbnail = sharp
          ? await sharp(raw).resize(300, 300, { fit: "cover" }).jpeg().toBuffer()
          : await generateThumbnail(raw, { width: 300 });
      }
    }

    return {
      body: { text: this._body },
      footer: { text: this._footer },
      header: {
        title: this._title,
        subtitle: this._subtitle,
        hasMediaAttachment: hasMedia,
        ...(jpegThumbnail ? { jpegThumbnail } : {}),
        ...(this._location ? { locationMessage: this._location } : {}),
        ...(this._data
          ? await prepareWAMessageMedia(this._data, {
              upload: this._sock.waUploadToServer,
            }).catch((e) => {
              /* graceful fall-through when the media type isn't uploadable */
              if (String(e).includes("Invalid media type")) return this._data;
              throw e;
            })
          : {}),
      },
      nativeFlowMessage: {
        messageParamsJson: JSON.stringify(this._params),
        buttons: this._buttons,
      },
    };
  }

  /**
   * Build the full WAMessage. Does not send it.
   * @param {string} jid
   * @param {import('baileys').MiscMessageGenerationOptions} [options]
   * @returns {Promise<import('baileys').proto.WebMessageInfo>}
   */
  async build(jid, options = {}) {
    const message = await this.toCard();
    return generateWAMessageFromContent(
      jid,
      {
        ...this._extraPayload,
        interactiveMessage: {
          ...message,
          contextInfo: this._contextInfo,
          ...(this._viewOnce ? { viewOnce: true } : {}),
        },
      },
      { ...options },
    );
  }

  /**
   * Build and relay the message with native_flow biz nodes attached.
   *
   * If the card carries exactly one business-flow button (catalog_message,
   * mpm, product_message, review_and_pay, review_order, payment_info) and the
   * caller didn't pass an explicit `additionalNodes`, the matching biz node
   * (`{ tag:"biz", attrs:{ native_flow_name } }`) is attached automatically.
   *
   * @param {string} jid
   * @param {import('baileys').MessageRelayOptions} [options]
   * @returns {Promise<import('baileys').proto.WebMessageInfo>}
   */
  async send(jid, options = {}) {
    const msg = await this.build(jid, options);

    let additionalNodes = NATIVE_FLOW_NODES;
    if (this._buttons.length === 1) {
      const only = this._buttons[0]?.name;
      if (BIZ_FLOW_NAMES.has(only)) additionalNodes = Button.bizNode(only);
    }

    await this._sock.relayMessage(msg.key.remoteJid, msg.message, {
      messageId: msg.key.id,
      additionalNodes,
      ...options,
    });
    return msg;
  }
}

/**
 * native_flow button names that require their name echoed back in the relay
 * `biz` node rather than the generic "mixed" native_flow node.
 * @type {Set<string>}
 */
const BIZ_FLOW_NAMES = new Set([
  "catalog_message",
  "mpm",
  "product_message",
  "review_and_pay",
  "review_order",
  "payment_info",
  "order_details",
]);

/**
 * Ad / "in-app" message builder. Renders like a click-to-WhatsApp ad card: a
 * rich `externalAdReply` banner (title + body + thumbnail) sitting ABOVE a
 * normal interactive message, optionally with an automated greeting line and
 * native_flow buttons — all in a single message.
 *
 * Extends {@link Button}, so every button helper is available
 * (`addButton`, `addReply`, `addUrl`, `addCopy`, `addSelection`/`makeSection`,
 * the business buttons, etc.). The ad banner is configured via `setAd()` and
 * the greeting via `setGreeting()`.
 *
 * @example
 *   await new Ad(c)
 *     .setBody("Pesan utama promo kamu")
 *     .setFooter("Rimuru MD")
 *     .setAd({
 *       title: "Promo Spesial",
 *       body: "Klik untuk info lebih lanjut",
 *       thumbnail: "https://i.ibb.co.com/Ng7C8k6t/2d55ba5a0110a9c3f7e65f163d2571a5.jpg",
 *       sourceUrl: "https://rimuru.dev",
 *       largerThumbnail: true,
 *     })
 *     .setGreeting("Halo! Selamat datang ")
 *     .addButton("inapp_signup", {})
 *     .addUrl("Info Lanjut", "https://rimuru.dev")
 *     .send(c.chat)
 */
export class Ad extends Button {
  /**
   * @param {import('baileys').WASocket | import('../context.js').Ctx} client
   */
  constructor(client) {
    super(client);

    /** @type {{title?:string, body?:string, thumbnail?:string|Buffer, mediaType?:number, sourceUrl?:string, sourceId?:string, largerThumbnail?:boolean, showAttribution?:boolean, extra?:Record<string,any>}} */
    this._ad = {};

    /** @type {{body?:string, ctaType?:string, ctaPayload?:string}|undefined} */
    this._greeting = undefined;
  }

  /**
   * Configure the click-to-WhatsApp ad banner shown above the message.
   * `thumbnail` accepts a url or Buffer (resized to a 300x300 jpeg).
   * `mediaType`: 'IMAGE' (default) | 'VIDEO' | 'NONE'.
   * @param {{title?:string, body?:string, thumbnail?:string|Buffer, mediaType?:'NONE'|'IMAGE'|'VIDEO', sourceUrl?:string, sourceId?:string, largerThumbnail?:boolean, showAttribution?:boolean} & Record<string, any>} opts
   */
  setAd({
    title,
    body,
    thumbnail,
    mediaType = "IMAGE",
    sourceUrl,
    sourceId,
    largerThumbnail = true,
    showAttribution = true,
    ...extra
  } = {}) {
    const mediaMap = { NONE: 0, IMAGE: 1, VIDEO: 2 };
    this._ad = {
      title,
      body,
      thumbnail,
      mediaType: mediaMap[mediaType] ?? 1,
      sourceUrl,
      sourceId,
      largerThumbnail,
      showAttribution,
      extra,
    };
    return this;
  }

  /**
   * Add an automated greeting line shown inside the ad card.
   * @param {string} body
   * @param {{ctaType?: string, ctaPayload?: string}} [opts]
   */
  setGreeting(body, { ctaType = "", ctaPayload = "" } = {}) {
    if (typeof body !== "string") {
      throw new TypeError("Greeting body must be a string");
    }
    this._greeting = { body, ctaType, ctaPayload };
    return this;
  }

  /**
   * Resolve the `externalAdReply` contextInfo block (uploading the thumbnail
   * if a buffer/url was provided).
   * @returns {Promise<import('baileys').proto.ContextInfo.IExternalAdReplyInfo>}
   */
  async toExternalAdReply() {
    const ad = this._ad || {};

    let thumbnailUrl;
    let jpegThumbnail;
    if (ad.thumbnail) {
      if (typeof ad.thumbnail === "string" && /^https?:\/\//i.test(ad.thumbnail)) {
        thumbnailUrl = ad.thumbnail;
      }
      const raw = Buffer.isBuffer(ad.thumbnail)
        ? ad.thumbnail
        : await BaseBuilder.fetchBuffer(ad.thumbnail, {}, { silent: true });
      if (raw && raw.length) {
        jpegThumbnail = sharp
          ? await sharp(raw).resize(300, 300, { fit: "cover" }).jpeg().toBuffer()
          : await generateThumbnail(raw, { width: 300 });
      }
    }

    return {
      title: ad.title ?? this._title ?? "",
      body: ad.body ?? "",
      mediaType: ad.mediaType ?? 1,
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      ...(jpegThumbnail ? { thumbnail: jpegThumbnail } : {}),
      ...(ad.sourceUrl ? { sourceUrl: ad.sourceUrl } : {}),
      ...(ad.sourceId ? { sourceId: ad.sourceId } : {}),
      renderLargerThumbnail: !!ad.largerThumbnail,
      showAdAttribution: !!ad.showAttribution,
      ...(this._greeting
        ? {
            automatedGreetingMessageShown: true,
            greetingMessageBody: this._greeting.body,
            ...(this._greeting.ctaType
              ? { automatedGreetingMessageCtaType: this._greeting.ctaType }
              : {}),
            ...(this._greeting.ctaPayload
              ? { ctaPayload: this._greeting.ctaPayload }
              : {}),
          }
        : {}),
      ...(ad.extra || {}),
    };
  }

  /**
   * Build the interactive message with the ad banner merged into contextInfo.
   * @param {string} jid
   * @param {import('baileys').MiscMessageGenerationOptions} [options]
   * @returns {Promise<import('baileys').proto.WebMessageInfo>}
   */
  async build(jid, options = {}) {
    const card = await this.toCard();
    const externalAdReply = await this.toExternalAdReply();

    return generateWAMessageFromContent(
      jid,
      {
        ...this._extraPayload,
        interactiveMessage: {
          ...card,
          contextInfo: {
            ...this._contextInfo,
            externalAdReply,
          },
          ...(this._viewOnce ? { viewOnce: true } : {}),
        },
      },
      { ...options },
    );
  }
}

/**
 * Shop storefront message — renders a tappable "View shop" / storefront card
 * that opens a WhatsApp Business catalog. Unlike the catalog native_flow
 * button, the storefront proto (`interactiveMessage.shopStorefrontMessage`)
 * relays cleanly into GROUPS as well as private chats.
 *
 * @example
 *   await new Shop(c)
 *     .setTitle("Rimuru Store")
 *     .setBody("Lihat katalog produk kami")
 *     .setFooter("Rimuru MD")
 *     .setProductId("1234567890")        // catalog product/storefront id
 *     .setSurface("WA")                  // WA | IG | FB
 *     .setImage("https://i.ibb.co.com/Ng7C8k6t/2d55ba5a0110a9c3f7e65f163d2571a5.jpg")
 *     .send(c.chat)
 */
export class Shop extends BaseBuilder {
  /**
   * @param {import('baileys').WASocket | import('../context.js').Ctx} client
   */
  constructor(client) {
    super();
    this._sock = resolveSock(client);

    /** @type {string} catalog product / storefront id */
    this._productId = "";

    /** @type {number} ShopMessage.Surface: 1=FB 2=IG 3=WA */
    this._surface = 3;

    /** @type {number} */
    this._messageVersion = 2;

    /** @type {import('baileys').AnyMessageContent | undefined} header media */
    this._data = undefined;

    /** @type {Array<{name:string, buttonParamsJson:string}>} */
    this._buttons = [];
  }

  /** @param {string} id - catalog product/storefront id */
  setProductId(id) {
    this._productId = String(id ?? "");
    return this;
  }

  /** @param {'FB'|'IG'|'WA'|number} surface */
  setSurface(surface = "WA") {
    const map = { UNKNOWN: 0, FB: 1, IG: 2, WA: 3 };
    this._surface =
      typeof surface === "number" ? surface : (map[String(surface).toUpperCase()] ?? 3);
    return this;
  }

  /** @param {number} v */
  setMessageVersion(v) {
    this._messageVersion = Number(v) || 2;
    return this;
  }

  /** @param {string|Buffer} path @param {Record<string, any>} [options] */
  setImage(path, options = {}) {
    if (!path) throw new Error("Url or buffer needed");
    this._data = Buffer.isBuffer(path)
      ? { image: path, ...options }
      : { image: { url: path }, ...options };
    return this;
  }

  /** @param {import('baileys').AnyMessageContent} obj */
  setMedia(obj) {
    if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
      throw new TypeError("Media must be a plain object");
    }
    this._data = obj;
    return this;
  }

  /**
   * Optional extra native_flow button (e.g. a quick_reply CTA) shown under the
   * storefront card.
   * @param {string} name
   * @param {string|Record<string, any>} [params]
   */
  addButton(name, params = {}) {
    this._buttons.push({
      name,
      buttonParamsJson:
        typeof params === "string" ? params : JSON.stringify(params),
    });
    return this;
  }

  /**
   * @param {string} jid
   * @param {import('baileys').MiscMessageGenerationOptions} [options]
   * @returns {Promise<import('baileys').proto.WebMessageInfo>}
   */
  async build(jid, options = {}) {
    const header = this._data
      ? await prepareWAMessageMedia(this._data, {
          upload: this._sock.waUploadToServer,
        }).catch((e) => {
          if (String(e).includes("Invalid media type")) return {};
          throw e;
        })
      : {};

    const hasMedia = !!this._data;

    return generateWAMessageFromContent(
      jid,
      {
        ...this._extraPayload,
        interactiveMessage: {
          header: {
            title: this._title,
            subtitle: this._subtitle,
            hasMediaAttachment: hasMedia,
            ...header,
          },
          body: { text: this._body },
          footer: { text: this._footer },
          contextInfo: this._contextInfo,
          shopStorefrontMessage: {
            id: this._productId,
            surface: this._surface,
            messageVersion: this._messageVersion,
          },
          ...(this._buttons.length
            ? {
                nativeFlowMessage: {
                  messageParamsJson: "",
                  buttons: this._buttons,
                },
              }
            : {}),
        },
      },
      { ...options },
    );
  }

  /**
   * Build and relay the storefront card (works in groups & private chats).
   * @param {string} jid
   * @param {import('baileys').MessageRelayOptions} [options]
   * @returns {Promise<import('baileys').proto.WebMessageInfo>}
   */
  async send(jid, options = {}) {
    const msg = await this.build(jid, options);
    await this._sock.relayMessage(msg.key.remoteJid, msg.message, {
      messageId: msg.key.id,
      additionalNodes: NATIVE_FLOW_NODES,
      ...options,
    });
    return msg;
  }
}

/**
 * Classic "hydrated" template-message buttons — the WhatsApp Business-API
 * style buttons (quick reply / url / call) that render on ordinary bot
 * accounts WITHOUT a registered business profile, unlike the native_flow
 * catalog/mpm/flow buttons which need merchant onboarding.
 *
 * Supports an optional media/location/document header, title, body, footer,
 * and up to 3 buttons. Built as `templateMessage.hydratedTemplate`.
 *
 * @example
 *   await new TemplateButton(c)
 *     .setBody("Pilih aksi")
 *     .setFooter("Rimuru MD")
 *     .setImage("https://.../banner.jpg")
 *     .addQuickReply("Menu", ".menu")
 *     .addUrl("Web", "https://rimuru.dev")
 *     .addCall("Owner", "62851xxxx")
 *     .send(c.chat)
 */
export class TemplateButton extends BaseBuilder {
  /**
   * @param {import('baileys').WASocket | import('../context.js').Ctx} client
   */
  constructor(client) {
    super();
    this._sock = resolveSock(client);

    /** @type {Array<import('baileys').proto.IHydratedTemplateButton>} */
    this._buttons = [];

    /** @type {import('baileys').AnyMessageContent | undefined} header media */
    this._data = undefined;
  }

  /**
   * Attach a media/location header. Accepts url or buffer for image/video/doc,
   * or a `{ location: {...} }` / raw header object.
   * @param {string|Buffer} path
   * @param {Record<string, any>} [options]
   */
  setImage(path, options = {}) {
    if (!path) throw new Error("Url or buffer needed");
    this._data = Buffer.isBuffer(path)
      ? { image: path, ...options }
      : { image: { url: path }, ...options };
    return this;
  }

  /** @param {string|Buffer} path @param {Record<string, any>} [options] */
  setVideo(path, options = {}) {
    if (!path) throw new Error("Url or buffer needed");
    this._data = Buffer.isBuffer(path)
      ? { video: path, ...options }
      : { video: { url: path }, ...options };
    return this;
  }

  /** @param {string|Buffer} path @param {Record<string, any>} [options] */
  setDocument(path, options = {}) {
    if (!path) throw new Error("Url or buffer needed");
    this._data = Buffer.isBuffer(path)
      ? { document: path, ...options }
      : { document: { url: path }, ...options };
    return this;
  }

  /** @param {import('baileys').AnyMessageContent} obj */
  setMedia(obj) {
    if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
      throw new TypeError("Media must be a plain object");
    }
    this._data = obj;
    return this;
  }

  /**
   * Quick-reply button — sends `id` (or display text) back as a reply.
   * @param {string} displayText
   * @param {string} [id]
   */
  addQuickReply(displayText = "", id = displayText) {
    this._buttons.push({
      index: this._buttons.length + 1,
      quickReplyButton: { displayText, id },
    });
    return this;
  }

  /**
   * URL button — opens a link.
   * @param {string} displayText
   * @param {string} url
   * @param {{webview?: 'FULL'|'TALL'|'COMPACT'}} [opts]
   */
  addUrl(displayText = "", url = "", { webview } = {}) {
    const presMap = { FULL: 1, TALL: 2, COMPACT: 3 };
    const urlButton = { displayText, url };
    if (webview && presMap[webview]) urlButton.webviewPresentation = presMap[webview];
    this._buttons.push({ index: this._buttons.length + 1, urlButton });
    return this;
  }

  /**
   * Call button — dials a phone number.
   * @param {string} displayText
   * @param {string} phoneNumber - international format, no `+`
   */
  addCall(displayText = "", phoneNumber = "") {
    this._buttons.push({
      index: this._buttons.length + 1,
      callButton: { displayText, phoneNumber },
    });
    return this;
  }

  /**
   * Build the hydratedFourRowTemplate. Resolves media header if set.
   * @param {string} jid
   * @param {import('baileys').MiscMessageGenerationOptions} [options]
   */
  async build(jid, options = {}) {
    const header = this._data
      ? await prepareWAMessageMedia(this._data, {
          upload: this._sock.waUploadToServer,
        })
      : {};

    return generateWAMessageFromContent(
      jid,
      {
        ...this._extraPayload,
        templateMessage: {
          hydratedTemplate: {
            ...header,
            hydratedContentText: this._body,
            hydratedFooterText: this._footer,
            ...(this._title ? { hydratedTitleText: this._title } : {}),
            hydratedButtons: this._buttons,
          },
          contextInfo: this._contextInfo,
        },
      },
      { ...options },
    );
  }

  /**
   * @param {string} jid
   * @param {import('baileys').MessageRelayOptions} [options]
   */
  async send(jid, options = {}) {
    if (this._buttons.length < 1)
      throw new Error("TemplateButton requires at least one button");
    const msg = await this.build(jid, options);
    await this._sock.relayMessage(msg.key.remoteJid, msg.message, {
      messageId: msg.key.id,
      ...options,
    });
    return msg;
  }
}

/**
 * Legacy buttonsMessage builder with a location header + jpeg thumbnail.
 */
export class ButtonV2 extends BaseBuilder {
  /**
   * @param {import('baileys').WASocket | import('../context.js').Ctx} client
   */
  constructor(client) {
    super();
    this._sock = resolveSock(client);

    /** @type {string|Buffer|undefined} */
    this._image = undefined;

    /** @type {Record<string, any>|undefined} */
    this._data = undefined;

    /** @type {Array<{buttonId:string, buttonText:{displayText:string}, type:number}>} */
    this._buttons = [];
  }

  addButton(displayText = "", buttonId = crypto.randomUUID()) {
    this._buttons.push({ buttonId, buttonText: { displayText }, type: 1 });
    return this;
  }

  /** @param {Record<string, any>} obj */
  addRawButton(obj) {
    if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
      throw new TypeError("Buttons must be a plain object");
    }
    this._buttons.push(obj);
    return this;
  }

  /** @param {string|Buffer} path */
  setThumbnail(path) {
    if (!path) throw new Error("Url or buffer needed");
    this._image = path;
    return this;
  }

  /** @param {Record<string, any>} obj */
  setMedia(obj) {
    if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
      throw new TypeError("Media must be a plain object");
    }
    this._data = obj;
    return this;
  }

  /**
   * @param {string} jid
   * @param {import('baileys').MiscMessageGenerationOptions} [options]
   * @returns {Promise<import('baileys').proto.WebMessageInfo>}
   */
  async build(jid, options = {}) {
    const thumbnail = this._image
      ? await BaseBuilder.resize(
          Buffer.isBuffer(this._image)
            ? this._image
            : await BaseBuilder.fetchBuffer(this._image, {}, { silent: true }),
          300,
          300,
        )
      : null;

    return generateWAMessageFromContent(
      jid,
      {
        ...this._extraPayload,
        buttonsMessage: {
          contentText: this._body,
          footerText: this._footer,
          ...(this._data
            ? this._data
            : {
                headerType: 6,
                locationMessage: {
                  degreesLatitude: 0,
                  degreesLongitude: 0,
                  name: this._title,
                  address: this._subtitle,
                  jpegThumbnail: thumbnail,
                },
              }),
          viewOnce: true,
          contextInfo: this._contextInfo,
          buttons: [...this._buttons],
        },
      },
      { ...options },
    );
  }

  /**
   * @param {string} jid
   * @param {import('baileys').MessageRelayOptions} [options]
   * @returns {Promise<import('baileys').proto.WebMessageInfo>}
   */
  async send(jid, options = {}) {
    if (this._buttons.length < 1)
      throw new Error("ButtonV2 requires at least one button");
    const msg = await this.build(jid, options);
    await this._sock.relayMessage(msg.key.remoteJid, msg.message, {
      messageId: msg.key.id,
      additionalNodes: NATIVE_FLOW_NODES,
      ...options,
    });
    return msg;
  }
}

/**
 * Carousel of `Button.toCard()` payloads.
 */
export class Carousel extends BaseBuilder {
  /**
   * @param {import('baileys').WASocket | import('../context.js').Ctx} client
   */
  constructor(client) {
    super();
    this._sock = resolveSock(client);

    /** @type {Array<import('baileys').proto.IInteractiveMessage>} */
    this._cards = [];
  }

  /**
   * Add one or more cards. Each card must carry a media header (created via
   * `Button.setImage/setVideo(...).toCard()`).
   * @param {import('baileys').proto.IInteractiveMessage|import('baileys').proto.IInteractiveMessage[]} card
   */
  addCard(card) {
    const cards = Array.isArray(card) ? card : [card];
    const baseIndex = this._cards.length;
    for (const [index, c] of cards.entries()) {
      if (!c?.header?.hasMediaAttachment) {
        throw new Error(
          `Card [${baseIndex + index}] must include an image or video in header`,
        );
      }
    }
    this._cards.push(...cards);
    return this;
  }

  /**
   * @param {string} jid
   * @param {import('baileys').MiscMessageGenerationOptions} [options]
   */
  build(jid, options = {}) {
    return generateWAMessageFromContent(
      jid,
      {
        ...this._extraPayload,
        interactiveMessage: {
          header: { hasMediaAttachment: false },
          body: { text: this._body },
          footer: { text: this._footer },
          contextInfo: this._contextInfo,
          carouselMessage: { cards: this._cards },
        },
      },
      { ...options },
    );
  }

  /**
   * @param {string} jid
   * @param {import('baileys').MessageRelayOptions} [options]
   */
  async send(jid, options = {}) {
    const msg = this.build(jid, options);
    await this._sock.relayMessage(msg.key.remoteJid, msg.message, {
      messageId: msg.key.id,
      additionalNodes: NATIVE_FLOW_NODES,
      ...options,
    });
    return msg;
  }
}

/**
 * Meta AI rich response builder. Composes a `botForwardedMessage` with the
 * full set of GenAI primitives: markdown text + inline links / citations /
 * latex, syntax-highlighted code, table, grid image, reels carousel, citation
 * source list, plus Rimuru extras (addLatex auto-render, addMap, addDynamic
 * GIF, addInlineImage, addPoll). GIFs and polls are dispatched as separate
 * follow-up messages on send().
 */
/**
 * Serialize the unified response payload for `richResponseMessage`.
 *
 * Non-ASCII characters are escaped (`\uXXXX`) by default: that is what the
 * WhatsApp client expects, and plain UTF-8 can render as broken glyphs.
 *
 * @param {{sections: object[], footerSections?: object[], embeddedScreens?: object[], escapeUnicode?: boolean, gzip?: boolean, enabled?: boolean}} opts
 */
async function buildUnifiedResponse({
  sections,
  footerSections,
  embeddedScreens,
  escapeUnicode = true,
  gzip = false,
  enabled = true,
} = {}) {
  if (!enabled) return { data: "" };

  const payload = {
    response_id: crypto.randomUUID(),
    sections: await waitAllPromises(sections || []),
  };
  if (footerSections?.length) {
    payload.footer_sections = await waitAllPromises(footerSections);
  }
  if (embeddedScreens?.length) {
    payload.embedded_screens = await waitAllPromises(embeddedScreens);
  }

  const json = JSON.stringify(payload);
  const escaped = escapeUnicode
    ? json.replace(
        /[\u007f-\uffff]/g,
        (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
      )
    : json;

  return {
    data: Buffer.from(escaped).toString("base64"),
    ...(gzip ? { gzipData: zlib.gzipSync(Buffer.from(escaped)) } : {}),
  };
}

export class AIRich {
  /**
   * @param {import('baileys').WASocket | import('../context.js').Ctx} client
   */
  constructor(client) {
    this._sock = resolveSock(client);

    /** @type {string} */
    this._title = "";

    /** @type {string} */
    this._footer = "";

    /** @type {import('baileys').WAContextInfo} */
    this._contextInfo = {};

    /** @type {Array<Record<string, any>>} */
    this._submessages = [];

    /** @type {Array<Record<string, any>>} */
    this._sections = [];

    /** @type {Array<Record<string, any>>} */
    this._richResponseSources = [];

    /** @type {string} */
    this._botResponseId = crypto.randomUUID();

    /**
     * GIFs queued by addDynamic — dispatched as separate animated
     * videoMessages from send() since rich-response cannot animate inline.
     * @type {Array<{url: string, caption?: string}>}
     */
    this._pendingGifs = [];

    /**
     * Polls queued by addPoll — dispatched as separate pollCreation messages.
     * @type {Array<{name: string, values: string[], selectableCount: number}>}
     */
    this._pendingPolls = [];
  }

  /**
   * Set the small "messageDisclaimerText" shown above the rich response (e.g.
   * the bot brand / attribution string).
   * @param {string} title
   */
  setTitle(title) {
    if (typeof title !== "string") throw new TypeError("Title must be a string");
    this._title = title;
    return this;
  }

  /** Backward-compatible alias of {@link setTitle}. */
  setDisclaimer(text) {
    return this.setTitle(text);
  }

  /**
   * Set a footer line, rendered as a trailing GenAIMetadataText primitive in
   * the unified layout when build() runs.
   * @param {string} footer
   */
  setFooter(footer) {
    if (typeof footer !== "string")
      throw new TypeError("Footer must be a string");
    this._footer = footer;
    return this;
  }

  /** @param {import('baileys').WAContextInfo} obj */
  setContextInfo(obj) {
    if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
      throw new TypeError("ContextInfo must be a plain object");
    }
    this._contextInfo = obj;
    return this;
  }

  /**
   * Set the bot response id (defaults to a fresh UUID per builder).
   * @param {string} id
   */
  setBotResponseId(id) {
    if (typeof id !== "string" || !id) {
      throw new TypeError("Bot response id must be a non-empty string");
    }
    this._botResponseId = id;
    return this;
  }

  /**
   * Wrap a primitive (or array of primitives) in a GenAI layout view-model.
   * `Single` → single primitive, anything else → primitives array.
   * @param {string} name  e.g. 'Single' | 'HScroll' | 'ActionRow'
   * @param {object|object[]} data
   */
  static newLayout(name, data, extra = {}) {
    return {
      ...extra,
      view_model: {
        [Array.isArray(data) ? "primitives" : "primitive"]: data,
        __typename: `GenAI${name}LayoutViewModel`,
      },
    };
  }

  /**
   * Push a raw submessage object (escape hatch).
   * @param {object|object[]} submessage
   */
  addSubmessage(submessage) {
    const items = Array.isArray(submessage) ? submessage : [submessage];
    for (const item of items) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        throw new TypeError("Submessage must be a plain object or array");
      }
      this._submessages.push(item);
    }
    return this;
  }

  /**
   * Push a raw unified-response section object (escape hatch).
   * @param {object|object[]} section
   */
  addSection(section) {
    const items = Array.isArray(section) ? section : [section];
    for (const item of items) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        throw new TypeError("Section must be a plain object or array");
      }
      this._sections.push(item);
    }
    return this;
  }

  /**
   * Add a markdown text block. Inline entities are auto-extracted:
   *   - `[label](url)`            → trusted hyperlink
   *   - `[](url)`                 → numbered citation
   *   - `[label|w|h|fh|pad]<url>` → latex image entity (url = rendered image)
   *
   * @param {string} text
   * @param {{hyperlink?: boolean, citation?: boolean, latex?: boolean}} [opts]
   */
  addText(text, { hyperlink = true, citation = true, latex = true } = {}) {
    if (typeof text !== "string") throw new TypeError("Text must be a string");

    const { text: extractedText, inline_entities } = extractIE(text, {
      hyperlink,
      citation,
      latex,
    });

    this._submessages.push({
      messageType: 2,
      messageText: extractedText,
    });

    this._sections.push({
      view_model: {
        primitive: {
          text: extractedText,
          ...(inline_entities.length && { inline_entities }),
          __typename: "GenAIMarkdownTextUXPrimitive",
        },
        __typename: "GenAISingleLayoutViewModel",
      },
    });

    return this;
  }

  /**
   * Add a syntax-highlighted code block.
   * @param {string} language
   * @param {string} code
   */
  addCode(language, code) {
    if (typeof language !== "string" || typeof code !== "string") {
      throw new TypeError("Language and code must be a string");
    }

    const meta = AIRich.tokenizer(code, language);

    this._submessages.push({
      messageType: 5,
      codeMetadata: { codeLanguage: language, codeBlocks: meta.codeBlock },
    });

    this._sections.push({
      view_model: {
        primitive: {
          language,
          code_blocks: meta.unified_codeBlock,
          __typename: "GenAICodeUXPrimitive",
        },
        __typename: "GenAISingleLayoutViewModel",
      },
    });

    return this;
  }

  /**
   * Add a table. First row is treated as the header. Cells support the same
   * inline-entity syntax as addText (hyperlink / citation / latex).
   * @param {string[][]} table
   * @param {{hyperlink?: boolean, citation?: boolean, latex?: boolean}} [opts]
   */
  addTable(table, { hyperlink = true, citation = true, latex = true } = {}) {
    if (!Array.isArray(table)) throw new TypeError("Table must be an array");

    const meta = AIRich.toTableMetadata(table, { hyperlink, citation, latex });

    this._submessages.push({
      messageType: 4,
      tableMetadata: { title: meta.title, rows: meta.rows },
    });

    this._sections.push({
      view_model: {
        primitive: {
          rows: meta.unified_rows,
          __typename: "GenATableUXPrimitive",
        },
        __typename: "GenAISingleLayoutViewModel",
      },
    });

    return this;
  }

  /**
   * Add a citation source list. Accepts a single `[favicon, url, name]` triple
   * or an array of them.
   * @param {Array<string> | Array<[string, string, string]>} sources
   */
  addSource(sources = []) {
    const isStringArr =
      Array.isArray(sources) && sources.every((i) => typeof i === "string");
    const isArrOfArr =
      Array.isArray(sources) &&
      sources.every(
        (i) => Array.isArray(i) && i.every((v) => typeof v === "string"),
      );
    if (!isStringArr && !isArrOfArr) {
      throw new TypeError(
        "Sources must be a string array or an array of string arrays",
      );
    }
    if (isStringArr) sources = [sources];

    const mapped = sources.map(([profile_url, url, text]) => ({
      source_type: "THIRD_PARTY",
      source_display_name: text ?? "",
      source_subtitle: "AI",
      source_url: url ?? "",
      favicon: {
        url: Toolkit.resolveMedia(this._sock, profile_url ?? "", "image"),
        mime_type: "image/jpeg",
        width: 16,
        height: 16,
      },
    }));

    this._sections.push({
      view_model: {
        primitive: {
          sources: mapped,
          __typename: "GenAISearchResultPrimitive",
        },
        __typename: "GenAISingleLayoutViewModel",
      },
    });

    return this;
  }

  /**
   * Add a horizontally-scrolling Reels carousel. Accepts a single reel object
   * or an array. Profile / thumbnail accept url, buffer, or base64. Field
   * aliases: username|title, profile|profile_url|profileIconUrl,
   * thumbnail|thumbnailUrl, url|videoUrl, source|reel_source, verified.
   * @param {object | object[]} reelsItems
   */
  addReels(reelsItems = []) {
    const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
    if (
      !(isObj(reelsItems) || (Array.isArray(reelsItems) && reelsItems.every(isObj)))
    ) {
      throw new TypeError("Reels items must be an object or an array of objects");
    }
    if (!Array.isArray(reelsItems)) reelsItems = [reelsItems];

    const reels = reelsItems.map((item) => ({
      ...item,
      _avatar: Toolkit.resolveMedia(
        this._sock,
        item.profileIconUrl ?? item.profile_url ?? item.profile ?? "",
        "image",
      ),
      _thumbnail: Toolkit.resolveMedia(
        this._sock,
        item.thumbnailUrl ?? item.thumbnail ?? "",
        "image",
      ),
    }));

    this._submessages.push({
      messageType: 9,
      contentItemsMetadata: {
        contentType: 1,
        itemsMetadata: reels.map((item) => ({
          reelItem: {
            title: item.username ?? item.title ?? "",
            profileIconUrl: item._avatar,
            thumbnailUrl: item._thumbnail,
            videoUrl: item.videoUrl ?? item.url ?? "",
          },
        })),
      },
    });

    reels.forEach((item, idx) => {
      this._richResponseSources.push({
        provider: "UNKNOWN",
        thumbnailCDNURL: item._thumbnail,
        sourceProviderURL: item.videoUrl ?? item.url ?? "",
        sourceQuery: "",
        faviconCDNURL: item._avatar,
        citationNumber: idx + 1,
        sourceTitle: item.username ?? item.title ?? "",
      });
    });

    this._sections.push({
      view_model: {
        primitives: reels.map((item) => ({
          reels_url: item.videoUrl ?? item.url ?? "",
          thumbnail_url: item._thumbnail,
          creator: item.username ?? item.title ?? "",
          avatar_url: item._avatar,
          reels_title: item.reels_title ?? item.title ?? "",
          likes_count: item.likes_count ?? item.like ?? 0,
          shares_count: item.shares_count ?? item.share ?? 0,
          view_count: item.view_count ?? item.view ?? 0,
          reel_source: item.reel_source ?? item.source ?? "IG",
          is_verified: !!(item.is_verified || item.verified),
          __typename: "GenAIReelPrimitive",
        })),
        __typename: "GenAIHScrollLayoutViewModel",
      },
    });

    return this;
  }

  /**
   * Add a grid of images. Each entry may be a url, Buffer, or base64 string;
   * buffers/base64 are uploaded to the WhatsApp CDN. Pass `{resolveUrl:true}`
   * to force re-hosting of plain http(s) urls too.
   * @param {string|Buffer|Array<string|Buffer>} imageUrl
   * @param {{resolveUrl?: boolean}} [opts]
   */
  addImage(imageUrl, { resolveUrl = false } = {}) {
    if (
      !(
        typeof imageUrl === "string" ||
        Buffer.isBuffer(imageUrl) ||
        (Array.isArray(imageUrl) &&
          imageUrl.every((v) => typeof v === "string" || Buffer.isBuffer(v)))
      )
    ) {
      throw new TypeError("imageUrl must be string | buffer | array of those");
    }

    const list = (Array.isArray(imageUrl) ? imageUrl : [imageUrl]).map((v) => {
      const url = Toolkit.resolveMedia(this._sock, v, "image", { resolveUrl });
      return { imagePreviewUrl: url, imageHighResUrl: url, sourceUrl: url };
    });

    this._submessages.push({
      messageType: 1,
      gridImageMetadata: {
        gridImageUrl: { imagePreviewUrl: list[0]?.imagePreviewUrl },
        imageUrls: list,
      },
    });

    list.forEach(({ imagePreviewUrl }) => {
      this._sections.push({
        view_model: {
          primitive: {
            media: { url: imagePreviewUrl, mime_type: "image/png" },
            imagine_type: "IMAGE",
            status: { status: "READY" },
            __typename: "GenAIImaginePrimitive",
          },
          __typename: "GenAISingleLayoutViewModel",
        },
      });
    });

    return this;
  }

  /**
   * Add a video preview. Accepts a url, Buffer, an object
   * `{url, file_length?, duration?, thumbnail?, mime_type?}`, or an array of
   * those. Buffers are uploaded to the WhatsApp CDN. When `autoFill` is on
   * (default) and a field is missing, the video is fetched once to derive its
   * length, duration (moov/mvhd), and a preview thumbnail (ffmpeg frame).
   * Renders as a GenAIImagine ANIMATE primitive.
   *
   * @param {string|Buffer|object|Array<string|Buffer|object>} videoUrl
   * @param {{autoFill?: boolean}} [opts]
   */
  addVideo(videoUrl, { autoFill = true } = {}) {
    const isObjectVideo = (v) => v && typeof v === "object" && !Buffer.isBuffer(v) && v.url;

    const valid =
      typeof videoUrl === "string" ||
      Buffer.isBuffer(videoUrl) ||
      isObjectVideo(videoUrl) ||
      (Array.isArray(videoUrl) &&
        videoUrl.every(
          (v) => typeof v === "string" || Buffer.isBuffer(v) || isObjectVideo(v),
        ));
    if (!valid) {
      throw new TypeError("videoUrl must be string | buffer | object | array");
    }

    const items = Array.isArray(videoUrl) ? videoUrl : [videoUrl];

    this._submessages.push({
      messageType: 2,
      messageText: "[ video ]",
    });

    items.forEach((item) => {
      const isObject = isObjectVideo(item);

      const url = isObject
        ? Toolkit.resolveMedia(this._sock, item.url ?? "", "video")
        : Toolkit.resolveMedia(this._sock, item, "video");

      /* Fetch the bytes once and reuse for length/duration/thumbnail. */
      const bufferPromise = autoFill
        ? Promise.resolve(url).then((u) => Toolkit.fetchBuffer(u))
        : null;

      const file_length =
        isObject && item.file_length != null
          ? item.file_length
          : autoFill
            ? bufferPromise.then((b) => b?.length ?? 0)
            : 0;

      const duration =
        isObject && item.duration != null
          ? item.duration
          : autoFill
            ? bufferPromise.then((b) => Toolkit.getMp4Duration(b, { silent: true }))
            : 0;

      const thumbnail =
        isObject && item.thumbnail
          ? Toolkit.resolveMedia(this._sock, item.thumbnail, "image", {
              result: "base64",
              resize: true,
              width: 300,
              height: 300,
            })
          : autoFill && bufferPromise
            ? bufferPromise.then((b) =>
                Toolkit.getMp4Preview(b, { time: 0, result: "base64" }),
              )
            : null;

      this._sections.push(
        AIRich.newLayout("Single", {
          media: {
            url,
            mime_type: isObject ? (item.mime_type ?? "video/mp4") : "video/mp4",
            file_length,
            duration,
          },
          imagine_type: "ANIMATE",
          status: { status: "READY" },
          thumbnail: { raw_media: thumbnail },
          __typename: "GenAIImaginePrimitive",
        }),
      );
    });

    return this;
  }

  /**
   * Add product card(s). Object → single layout; array → horizontal scroll.
   * @param {object|object[]} data fields: title, brand, price, sale_price,
   *   product_url|url, image_url|image, icon_url|icon
   */
  addProduct(data = {}) {
    const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
    if (!(isObj(data) || (Array.isArray(data) && data.every(isObj)))) {
      throw new TypeError("Product must be an object or array of objects");
    }

    this._submessages.push({ messageType: 2, messageText: "[ product ]" });

    const items = Array.isArray(data) ? data : [data];
    const product = items.map((item) => ({
      title: item.title ?? "",
      brand: item.brand ?? "",
      price: item.price ?? "",
      sale_price: item.sale_price ?? "",
      product_url: item.product_url ?? item.url ?? "",
      image: {
        url: Toolkit.resolveMedia(this._sock, item.image_url ?? item.image ?? "", "image"),
      },
      additional_images: [
        {
          url: Toolkit.resolveMedia(this._sock, item.icon_url ?? item.icon ?? "", "image"),
        },
      ],
      __typename: "GenAIProductItemCardPrimitive",
    }));

    this._sections.push(
      AIRich.newLayout(
        Array.isArray(data) ? "HScroll" : "Single",
        Array.isArray(data) ? product : product[0],
      ),
    );

    return this;
  }

  /**
   * Add social post card(s) (IG / FB / Threads style). Array → carousel.
   * @param {object|object[]} data fields: title, subtitle, username,
   *   profile_picture_url|profile_url, verified, thumbnail_url|thumbnail,
   *   caption, like, comment, share, url, deeplink, source, footer, icon,
   *   orientation, post_type
   */
  addPost(data = {}) {
    const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
    if (!(isObj(data) || (Array.isArray(data) && data.every(isObj)))) {
      throw new TypeError("Post must be an object or array of objects");
    }

    const posts = Array.isArray(data) ? data : [data];
    this._submessages.push({ messageType: 2, messageText: "[ post ]" });

    const primitives = posts.map((p) => ({
      title: p.title ?? "",
      subtitle: p.subtitle ?? "",
      username: p.username ?? "",
      profile_picture_url: Toolkit.resolveMedia(
        this._sock,
        p.profile_picture_url ?? p.profile_url ?? p.profile ?? "",
        "image",
      ),
      is_verified: !!(p.is_verified || p.verified),
      thumbnail_url: Toolkit.resolveMedia(
        this._sock,
        p.thumbnail_url ?? p.thumbnail ?? "",
        "image",
      ),
      post_caption: p.post_caption ?? p.caption ?? "",
      likes_count: p.likes_count ?? p.like ?? 0,
      comments_count: p.comments_count ?? p.comment ?? 0,
      shares_count: p.shares_count ?? p.share ?? 0,
      post_url: p.post_url ?? p.url ?? "",
      post_deeplink: p.post_deeplink ?? p.deeplink ?? "",
      source_app: p.source_app || p.source || "INSTAGRAM",
      footer_label: p.footer_label ?? p.footer ?? "",
      footer_icon: Toolkit.resolveMedia(
        this._sock,
        p.footer_icon ?? p.icon ?? "",
        "image",
      ),
      is_carousel: posts.length > 1,
      orientation: p.orientation ?? "LANDSCAPE",
      post_type: p.post_type ?? "VIDEO",
      __typename: "GenAIPostPrimitive",
    }));

    this._sections.push(AIRich.newLayout("HScroll", primitives));

    return this;
  }

  /**
   * Add a metadata-text "tip" line (rendered subtly, like an AI footnote).
   * @param {string} text
   */
  addTip(text) {
    if (typeof text !== "string") throw new TypeError("Tip must be a string");
    this._submessages.push({ messageType: 2, messageText: text });
    this._sections.push(
      AIRich.newLayout("Single", {
        text,
        __typename: "GenAIMetadataTextPrimitive",
      }),
    );
    return this;
  }

  /**
   * Alias of {@link addTip} without any prefix.
   * @param {string} text
   */
  addMetadata(text) {
    return this.addTip(text);
  }

  /**
   * Add a plain image card (GenAIImagePrimitive, not the imagine variant).
   * @param {{full_image?: string|object, preview_image?: string|object, url?: string}} data
   */
  addImageCard(data = {}) {
    const media = (value) => {
      if (!value) return undefined;
      const item = typeof value === "string" ? { url: value } : { ...value };
      if (item.url) {
        item.url = Toolkit.resolveMedia(this._sock, item.url, "image");
      }
      return item;
    };

    const base = data.url ?? "";
    const full = media(data.full_image ?? base);
    const preview = media(data.preview_image ?? base);

    this._sections.push(
      AIRich.newLayout("Single", {
        ...(full ? { full_image: full } : {}),
        ...(preview ? { preview_image: preview } : {}),
        __typename: "GenAIImagePrimitive",
      }),
    );
    return this;
  }

  /**
   * Layout helpers - a section whose view-model holds several primitives.
   * @param {"Grid"|"VStack"|"ActionRow"} layout
   * @param {object[]} primitives
   */
  addLayout(layout, primitives) {
    if (!Array.isArray(primitives) || primitives.length === 0) {
      throw new TypeError("Primitives must be a non-empty array");
    }
    this._sections.push(AIRich.newLayout(layout, primitives));
    return this;
  }

  /** @param {object[]} primitives */
  addGrid(primitives) {
    return this.addLayout("Grid", primitives);
  }

  /** @param {object[]} primitives */
  addVStack(primitives) {
    return this.addLayout("VStack", primitives);
  }

  /** @param {object[]} primitives */
  addActionRow(primitives) {
    return this.addLayout("ActionRow", primitives);
  }

  /**
   * Add follow-up suggestion pills (tappable prompt chips). A single string
   * renders as a `Single` layout; multiple render as `HScroll` (or `ActionRow`
   * when `scroll:false`). Override with an explicit `layout`.
   * @param {string|string[]} suggestion
   * @param {{scroll?: boolean, layout?: string}} [opts]
   */
  addSuggest(suggestion, { scroll = true, layout } = {}) {
    if (
      !(
        typeof suggestion === "string" ||
        (Array.isArray(suggestion) &&
          suggestion.every((v) => typeof v === "string"))
      )
    ) {
      throw new TypeError("Suggestion must be a string or array of strings");
    }

    const list = Array.isArray(suggestion) ? suggestion : [suggestion];
    const suggest = list.map((text) => ({
      prompt_text: text,
      prompt_type: "SUGGESTED_PROMPT",
      __typename: "GenAIFollowUpSuggestionPillPrimitive",
    }));

    const type =
      layout ?? (suggest.length === 1 ? "Single" : scroll ? "HScroll" : "ActionRow");

    this._sections.push(
      AIRich.newLayout(type, type === "Single" ? suggest[0] : suggest),
    );
    return this;
  }

  /**
   * Add a divider (horizontal line or dotted).
   * @param {{type?: 'HORIZONTAL_LINE'|'DOT'}} [opts]
   */
  addDivider({ type = "HORIZONTAL_LINE" } = {}) {
    this._sections.push(
      AIRich.newLayout("Single", {
        type,
        __typename: "GenAIDividerPrimitive",
      }),
    );
    return this;
  }

  /**
   * Add vertical spacing.
   * @param {number} [spacing]
   */
  addSpacer(spacing = 8) {
    this._sections.push(
      AIRich.newLayout("Single", {
        spacing: Number(spacing) || 8,
        __typename: "GenAISpacerPrimitive",
      }),
    );
    return this;
  }

  /**
   * Add FOA markdown text.
   * @param {string} text
   */
  addFOAText(text) {
    if (typeof text !== "string") throw new TypeError("Text must be a string");
    this._submessages.push({ messageType: 2, messageText: text });
    this._sections.push(
      AIRich.newLayout("Single", { text, __typename: "FOATextPrimitive" }),
    );
    return this;
  }

  /**
   * Add a native LaTeX primitive. Clients may not render it; `addLatex` is
   * the image-rendered fallback.
   * @param {string} expression
   */
  addLatexNative(expression) {
    if (typeof expression !== "string") {
      throw new TypeError("Expression must be a string");
    }
    this._submessages.push({
      messageType: 2,
      messageText: `$$${expression}$$`,
    });
    this._sections.push(
      AIRich.newLayout("Single", {
        latex_expression: expression,
        item: { latex_expression: expression },
        __typename: "GenAILatexUXPrimitive",
      }),
    );
    return this;
  }

  /**
   * Add a thinking / progress status row.
   * @param {string} title
   * @param {{inProgress?: boolean, progress?: boolean}} [opts]
   */
  addThinking(
    title = "Thinking...",
    { inProgress = true, progress = false } = {},
  ) {
    this._sections.push(
      AIRich.newLayout("Single", {
        title,
        is_in_progress: !!inProgress,
        __typename: progress
          ? "GenAIBotProgressStatusPrimitive"
          : "GenAIBotThinkingStatusPrimitive",
      }),
    );
    return this;
  }

  /**
   * Add a task card.
   * @param {{id?: string, title?: string, subtitle?: string, status?: string}} task
   */
  addTask(task = {}) {
    const { id, title = "", subtitle = "", status = "PENDING" } = task;
    this._sections.push(
      AIRich.newLayout("Single", {
        task_id: id ?? crypto.randomUUID(),
        title,
        subtitle,
        status,
        __typename: "GenAITaskPrimitive",
      }),
    );
    return this;
  }

  /**
   * Add a third-party extension widget (calendar-event-list style).
   * @param {object|object[]} data fields: title, header, sections, actions
   *   ({label, state, kind, id, toast}), body
   * @param {{layout?: string}} [opts]
   */
  addWidget(data = {}, { layout } = {}) {
    const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
    if (!(isObj(data) || (Array.isArray(data) && data.every(isObj)))) {
      throw new TypeError("Widget must be an object or array of objects");
    }

    const widgets = (Array.isArray(data) ? data : [data]).map((item) => ({
      __typename: "GenAI3PExtWidgetPrimitive",
      header: {
        __typename: "GenAI3PExtWidgetStandardHeader",
        title: item.title ?? "",
        ...(item.header ?? {}),
      },
      body: {
        __typename: "GenAI3PExtCalendarEventList",
        sections: item.sections ?? [],
        ctas: (item.actions ?? []).map((action) => ({
          __typename: "GenAI3PExtWidgetCTA",
          label: action.label ?? "",
          state: action.state ?? "PENDING",
          kind: action.kind ?? "OTHER",
          tool_call_id: action.tool_call_id ?? action.id ?? "",
          ...(action.toast && {
            toast: {
              __typename: "GenAI3PExtWidgetToast",
              label: action.toast.label ?? action.label ?? "",
            },
          }),
        })),
        ...(item.body ?? {}),
      },
    }));

    this._submessages.push({ messageType: 2, messageText: "[ widget ]" });
    this._sections.push(
      AIRich.newLayout(
        layout ?? (Array.isArray(data) ? "HScroll" : "Single"),
        Array.isArray(data) ? widgets : widgets[0],
      ),
    );
    return this;
  }

  /**
   * Add footer action(s) - a CTA row under the response.
   * @param {object|object[]} data fields: text|cta_text, type|cta_type, url|cta_url
   * @param {{layout?: string}} [opts]
   */
  addFooterAction(data = {}, { layout } = {}) {
    const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
    if (!(isObj(data) || (Array.isArray(data) && data.every(isObj)))) {
      throw new TypeError("Footer action must be an object or array of objects");
    }

    const actions = (Array.isArray(data) ? data : [data]).map((item) => ({
      __typename: "GenAIFooterActionPrimitive",
      cta_text: item.text ?? item.cta_text ?? "",
      cta_type: item.type ?? item.cta_type ?? "OPEN_URL",
      cta_url: item.url ?? item.cta_url ?? "",
    }));

    this._submessages.push({
      messageType: 2,
      messageText: actions.map((a) => a.cta_text).join(" / "),
    });
    this._sections.push(
      AIRich.newLayout(
        layout ?? (Array.isArray(data) ? "HScroll" : "Single"),
        Array.isArray(data) ? actions : actions[0],
      ),
    );
    return this;
  }

  /**
   * Add a Bloks primitive (WhatsApp's internal UI framework payload).
   * @param {{type: string, data: string, uuid?: string}} bloks
   */
  addBloks({ type, data, uuid } = {}) {
    if (!type || !data) throw new TypeError("Bloks needs type and data");
    this._sections.push(
      AIRich.newLayout("Single", {
        type,
        data,
        uuid: uuid ?? crypto.randomUUID(),
        __typename: "FOABloksPrimitive",
      }),
    );
    return this;
  }

  /**
   * Escape hatch: push a raw primitive inside any layout.
   * @param {object} primitive
   * @param {{layout?: string, extra?: object}} [opts]
   */
  addPrimitive(primitive, { layout = "Single", extra } = {}) {
    if (!primitive || typeof primitive !== "object") {
      throw new TypeError("Primitive must be an object");
    }
    this._sections.push(AIRich.newLayout(layout, primitive, extra));
    return this;
  }

  /**
   * Render a LaTeX expression as a PNG via codecogs and embed it as an image.
   *
   * Why not the native `latexMetadata` (submessage type 8)? The WhatsApp
   * client has no renderer for proto-level LaTeX (same for `mapMetadata` /
   * `dynamicMetadata`) — those produce empty placeholders, so we fall back to
   * the gridImage primitive populated with an externally-rendered image.
   *
   * For an *inline* latex entity inside a text block, use `addText` with the
   * `[label|w|h]<image_url>` syntax instead.
   *
   * @param {string} expression - raw LaTeX source (e.g. `E = mc^2`)
   * @param {{dpi?: number, color?: string, bg?: string, inline?: boolean}} [opts]
   */
  addLatex(
    expression,
    { dpi = 200, color = "black", bg = "white", inline = false } = {},
  ) {
    const size = inline ? "\\inline" : "\\large";
    const raw = `\\dpi{${dpi}}\\bg{${bg}}\\color{${color}}${size} ${expression}`;
    const url = `https://latex.codecogs.com/png.image?${encodeURIComponent(raw)}`;
    return this.addImage([url]);
  }

  /**
   * Render a map area as a static image via the Yandex static-maps API and
   * embed it as a grid image. If `annotations` is non-empty and
   * `showAnnotations` is true, also appends a markdown text list of the pins.
   *
   * Note: Yandex uses `ll=LON,LAT` (longitude first) and max size 650x450.
   *
   * @param {{centerLatitude:number, centerLongitude:number, zoom?:number, width?:number, height?:number, showAnnotations?:boolean, annotations?: Array<{latitude:number, longitude:number, title?:string, body?:string, pin?:string}>}} opts
   */
  addMap({
    centerLatitude,
    centerLongitude,
    zoom = 14,
    width = 600,
    height = 400,
    showAnnotations = true,
    annotations = [],
  }) {
    const pins =
      annotations.length > 0
        ? annotations
        : [{ latitude: centerLatitude, longitude: centerLongitude }];
    const ptParam = pins
      .map((a) => `${a.longitude},${a.latitude},${a.pin || "pm2rdm"}`)
      .join("~");
    const w = Math.min(width, 650);
    const h = Math.min(height, 450);
    const url =
      `https://static-maps.yandex.ru/1.x/` +
      `?ll=${centerLongitude},${centerLatitude}` +
      `&z=${zoom}&size=${w},${h}&l=map&pt=${ptParam}`;

    this.addImage([url]);

    if (showAnnotations && annotations.length > 0) {
      const list = annotations
        .map(
          (a, i) =>
            `${i + 1}. **${a.title || "Pin"}** — ${a.body || `${a.latitude}, ${a.longitude}`}`,
        )
        .join("\n");
      this.addText(list);
    }
    return this;
  }

  /**
   * Queue an animated GIF for delivery. WhatsApp does NOT render the native
   * `dynamicMetadata` submessage (and a gridImage shows only a static frame),
   * so the GIF is dispatched as a separate animated `videoMessage` from
   * `send()`. Tenor `.gif` URLs are auto-rewritten to `.mp4` for faster upload.
   *
   * @param {string} url
   * @param {{caption?: string}} [opts]
   */
  addDynamic(url, { caption = "" } = {}) {
    this._pendingGifs.push({ url, caption });
    return this;
  }

  /**
   * Add an inline image (small image embedded next to text, tap to open URL).
   * @param {string} imageUrl
   * @param {{imageText?: string, alignment?: 'LEADING'|'TRAILING'|'CENTER', tapLinkUrl?: string, highResUrl?: string}} [opts]
   */
  addInlineImage(
    imageUrl,
    { imageText = "", alignment = "CENTER", tapLinkUrl = "", highResUrl } = {},
  ) {
    const alignMap = { LEADING: 0, TRAILING: 1, CENTER: 2 };
    const alignValue = alignMap[alignment] ?? 2;

    this._submessages.push({
      messageType: 3,
      imageMetadata: {
        imageUrl: {
          imagePreviewUrl: imageUrl,
          imageHighResUrl: highResUrl ?? imageUrl,
          sourceUrl: tapLinkUrl || "https://google.com",
        },
        imageText,
        alignment: alignValue,
        tapLinkUrl,
      },
    });

    this._sections.push({
      view_model: {
        primitive: {
          image_url: imageUrl,
          image_text: imageText,
          alignment,
          tap_link_url: tapLinkUrl,
          __typename: "GenAIInlineImagePrimitive",
        },
        __typename: "GenAISingleLayoutViewModel",
      },
    });

    return this;
  }

  /**
   * Image poll: shows the candidate images in the rich-response grid, then
   * dispatches a numbered text poll as a separate message.
   *
   * Each option may be a string (image URL) or `{ caption, imageUrl }`. With
   * `numbered:true` poll values are `"1","2",…`; otherwise captions are used.
   *
   * @param {string} question
   * @param {Array<string | {caption?: string, imageUrl?: string}>} options
   * @param {{numbered?: boolean, selectableCount?: number, showLegend?: boolean}} [opts]
   */
  addPoll(
    question,
    options,
    { numbered = true, selectableCount = 1, showLegend = true } = {},
  ) {
    const normalized = options.map((opt, i) =>
      typeof opt === "string"
        ? { caption: `Option ${i + 1}`, imageUrl: opt }
        : { caption: opt.caption || `Option ${i + 1}`, imageUrl: opt.imageUrl || null },
    );

    const images = normalized
      .map((o) => o.imageUrl)
      .filter((u) => typeof u === "string" && u.length > 0);
    if (images.length > 0) this.addImage(images);

    if (showLegend) {
      const legend = normalized
        .map((o, i) => `${i + 1}. **${o.caption}**`)
        .join("\n");
      this.addText(`**${question}**\n\n${legend}`);
    }

    this._pendingPolls.push({
      name: question,
      values: numbered
        ? normalized.map((_, i) => `${i + 1}`)
        : normalized.map((o) => o.caption),
      selectableCount,
    });

    return this;
  }

  /**
   * Build the raw rich-response message object. Async because media methods
   * (addImage/addVideo/addReels/addProduct/addPost/addSource) stash unresolved
   * CDN-upload promises in the sections — they are flushed here.
   * @param {{forwarded?: boolean, notification?: boolean, includesUnifiedResponse?: boolean, includesSubmessages?: boolean, quoted?: object, quotedParticipant?: string}} [opts]
   */
  async build({
    forwarded = true,
    notification = false,
    includesUnifiedResponse = true,
    includesSubmessages = true,
    quoted,
    quotedParticipant,
    footerSections,
    embeddedScreens,
    originalRecipientMetadata,
    escapeUnicode = true,
    gzip = false,
  } = {}) {
    const forward = forwarded
      ? {
          forwardingScore: 1,
          isForwarded: true,
          forwardedAiBotMessageInfo: { botJid: "0@bot" },
          forwardOrigin: 4,
        }
      : {};

    const notif = notification
      ? {
          sessionTransparencyMetadata: {
            disclaimerText: this._footer || this._title || "Rimuru MD",
            hcaId: `hca_${Date.now()}`,
            sessionTransparencyType: 1,
          },
        }
      : {};

    const qObj = quoted
      ? {
          stanzaId: quoted?.key?.id || quoted?.id,
          participant:
            quotedParticipant ||
            quoted?.key?.participant ||
            quoted?.key?.remoteJid,
          quotedMessage:
            typeof quoted === "object" && quoted !== null
              ? (quoted.message ?? quoted)
              : undefined,
        }
      : {};

    /* footer (setFooter) is appended as a trailing metadata-text section */
    const sections = this._footer
      ? [
          ...(await waitAllPromises(this._sections)),
          AIRich.newLayout("Single", {
            text: this._footer,
            __typename: "GenAIMetadataTextPrimitive",
          }),
        ]
      : [...(await waitAllPromises(this._sections))];

    return {
      messageContextInfo: {
        deviceListMetadata: {},
        deviceListMetadataVersion: 2,
        botMetadata: {
          messageDisclaimerText: this._title,
          botResponseId: this._botResponseId,
          richResponseSourcesMetadata: {
            sources: await waitAllPromises(this._richResponseSources),
          },
          ...notif,
        },
      },
      botForwardedMessage: {
        message: {
          richResponseMessage: {
            messageType: 1,
            submessages: includesSubmessages
              ? await waitAllPromises(this._submessages)
              : [],
            unifiedResponse: await buildUnifiedResponse({
              sections,
              footerSections,
              embeddedScreens,
              escapeUnicode,
              gzip,
              enabled: includesUnifiedResponse,
            }),
            ...(originalRecipientMetadata
              ? { originalRecipientMetadata }
              : {}),
            contextInfo: { ...forward, ...qObj, ...this._contextInfo },
          },
        },
      },
    };
  }

  /**
   * Build and relay the rich response. Pending GIFs (addDynamic) and polls
   * (addPoll) are dispatched afterwards as separate follow-up messages. Skips
   * the rich-response leg entirely if no submessages were registered.
   *
   * @param {string} jid
   * @param {{forwarded?: boolean, includesUnifiedResponse?: boolean} & import('baileys').MessageRelayOptions} [options]
   */
  async send(jid, options = {}) {
    const {
      forwarded,
      notification,
      includesUnifiedResponse,
      includesSubmessages,
      quoted,
      quotedParticipant,
      footerSections,
      embeddedScreens,
      originalRecipientMetadata,
      escapeUnicode,
      gzip,
      ...relayOpts
    } = options;
    let result;

    if (this._submessages.length > 0 || this._sections.length > 0) {
      const msg = await this.build({
        forwarded,
        notification,
        includesUnifiedResponse,
        includesSubmessages,
        quoted,
        quotedParticipant,
        footerSections,
        embeddedScreens,
        originalRecipientMetadata,
        escapeUnicode,
        gzip,
      });
      result = await this._sock.relayMessage(jid, msg, { ...relayOpts });
    }

    for (const gif of this._pendingGifs) {
      const url = /tenor\.com\/.+\.gif(\?.*)?$/i.test(gif.url)
        ? gif.url.replace(/\.gif(\?|$)/i, ".mp4$1")
        : gif.url;
      try {
        result = await this._sock.sendMessage(jid, {
          video: { url },
          gifPlayback: true,
          ...(gif.caption ? { caption: gif.caption } : {}),
        });
      } catch (_) {
        /* one GIF failing should not stop the rest */
      }
    }

    for (const poll of this._pendingPolls) {
      try {
        result = await this._sock.sendMessage(jid, {
          poll: {
            name: poll.name,
            values: poll.values,
            selectableCount: poll.selectableCount,
          },
        });
      } catch (_) {
        /* one poll failing should not stop the rest */
      }
    }

    return result;
  }

  /**
   * Tokenize source code into highlighted spans for the rich-response code block.
   * @param {string} code
   * @param {string} [lang='javascript']
   */
  static tokenizer(code, lang = "javascript") {
    const keywordsMap = {
      javascript: new Set([
        "break", "case", "catch", "continue", "debugger", "delete", "do",
        "else", "finally", "for", "function", "if", "in", "instanceof", "new",
        "return", "switch", "this", "throw", "try", "typeof", "var", "void",
        "while", "with", "true", "false", "null", "undefined", "class", "const",
        "let", "super", "extends", "export", "import", "yield", "static",
        "constructor", "async", "await", "get", "set",
      ]),

      typescript: new Set([
        "abstract", "any", "as", "asserts", "bigint", "boolean", "declare",
        "enum", "implements", "infer", "interface", "is", "keyof", "module",
        "namespace", "never", "readonly", "require", "number", "object",
        "override", "private", "protected", "public", "satisfies", "string",
        "symbol", "type", "unknown", "using", "from", "break", "case", "catch",
        "continue", "do", "else", "finally", "for", "function", "if", "new",
        "return", "switch", "this", "throw", "try", "var", "void", "while",
        "class", "const", "let", "extends", "import", "export", "async", "await",
      ]),

      python: new Set([
        "False", "None", "True", "and", "as", "assert", "async", "await",
        "break", "class", "continue", "def", "del", "elif", "else", "except",
        "finally", "for", "from", "global", "if", "import", "in", "is",
        "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try",
        "while", "with", "yield",
      ]),

      java: new Set([
        "abstract", "assert", "boolean", "break", "byte", "case", "catch",
        "char", "class", "const", "continue", "default", "do", "double", "else",
        "enum", "extends", "final", "finally", "float", "for", "goto", "if",
        "implements", "import", "instanceof", "int", "interface", "long",
        "native", "new", "package", "private", "protected", "public", "return",
        "short", "static", "strictfp", "super", "switch", "synchronized",
        "this", "throw", "throws", "transient", "try", "void", "volatile",
        "while",
      ]),

      golang: new Set([
        "break", "case", "chan", "const", "continue", "default", "defer",
        "else", "fallthrough", "for", "func", "go", "goto", "if", "import",
        "interface", "map", "package", "range", "return", "select", "struct",
        "switch", "type", "var",
      ]),

      c: new Set([
        "auto", "break", "case", "char", "const", "continue", "default", "do",
        "double", "else", "enum", "extern", "float", "for", "goto", "if", "int",
        "long", "register", "return", "short", "signed", "sizeof", "static",
        "struct", "switch", "typedef", "union", "unsigned", "void", "volatile",
        "while",
      ]),

      cpp: new Set([
        "alignas", "alignof", "and", "auto", "bool", "break", "case", "catch",
        "class", "const", "constexpr", "continue", "delete", "do", "double",
        "else", "enum", "explicit", "export", "extern", "false", "float", "for",
        "friend", "if", "inline", "int", "long", "mutable", "namespace", "new",
        "noexcept", "nullptr", "operator", "private", "protected", "public",
        "return", "short", "signed", "sizeof", "static", "struct", "switch",
        "template", "this", "throw", "true", "try", "typedef", "typename",
        "union", "unsigned", "using", "virtual", "void", "while",
      ]),

      php: new Set([
        "abstract", "and", "array", "as", "break", "callable", "case", "catch",
        "class", "clone", "const", "continue", "declare", "default", "do",
        "echo", "else", "elseif", "empty", "enddeclare", "endfor", "endforeach",
        "endif", "endswitch", "endwhile", "extends", "final", "finally", "fn",
        "for", "foreach", "function", "global", "goto", "if", "implements",
        "include", "include_once", "instanceof", "interface", "match",
        "namespace", "new", "null", "or", "private", "protected", "public",
        "require", "require_once", "return", "static", "switch", "throw",
        "trait", "try", "use", "var", "while", "yield",
      ]),

      rust: new Set([
        "as", "break", "const", "continue", "crate", "else", "enum", "extern",
        "false", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod",
        "move", "mut", "pub", "ref", "return", "self", "Self", "static",
        "struct", "super", "trait", "true", "type", "unsafe", "use", "where",
        "while",
      ]),

      html: new Set([
        "html", "head", "body", "div", "span", "p", "a", "img", "video",
        "audio", "script", "style", "link", "meta", "form", "input", "button",
        "table", "tr", "td", "th", "ul", "ol", "li", "section", "article",
        "header", "footer", "nav", "main",
      ]),

      bash: new Set([
        "if", "then", "else", "elif", "fi", "for", "while", "do", "done",
        "case", "esac", "function", "in", "select", "until", "break",
        "continue", "return", "export", "readonly", "local", "declare",
      ]),

      markdown: new Set(["#", "##", "###", "####", "#####", "######"]),
    };

    if (!lang || lang === "txt" || lang === "text" || lang === "plaintext") {
      return {
        codeBlock: [{ codeContent: code, highlightType: 0 }],
        unified_codeBlock: [{ content: code, type: "DEFAULT" }],
      };
    }

    const TYPE_MAP = {
      0: "DEFAULT",
      1: "KEYWORD",
      2: "METHOD",
      3: "STR",
      4: "NUMBER",
      5: "COMMENT",
    };

    const keywords = keywordsMap[lang.toLowerCase()] || new Set();
    const tokens = [];
    let i = 0;

    const push = (content, type) => {
      if (!content) return;
      const last = tokens[tokens.length - 1];
      if (last && last.highlightType === type) last.codeContent += content;
      else tokens.push({ codeContent: content, highlightType: type });
    };

    const isIdentifier = (char) => {
      switch (lang.toLowerCase()) {
        case "css":
          return /[a-zA-Z0-9_$-]/.test(char);
        case "html":
          return /[a-zA-Z0-9_$:-]/.test(char);
        default:
          return /[a-zA-Z0-9_$]/.test(char);
      }
    };

    while (i < code.length) {
      const c = code[i];

      if (/\s/.test(c)) {
        const s = i;
        while (i < code.length && /\s/.test(code[i])) i++;
        push(code.slice(s, i), 0);
        continue;
      }

      if (
        (c === "/" && code[i + 1] === "/") ||
        (c === "#" && ["python", "bash"].includes(lang.toLowerCase()))
      ) {
        const s = i;
        while (i < code.length && code[i] !== "\n") i++;
        push(code.slice(s, i), 5);
        continue;
      }

      if (c === '"' || c === "'" || c === "`") {
        const s = i;
        const q = c;
        i++;
        while (i < code.length) {
          if (code[i] === "\\" && i + 1 < code.length) i += 2;
          else if (code[i] === q) {
            i++;
            break;
          } else i++;
        }
        push(code.slice(s, i), 3);
        continue;
      }

      if (/[0-9]/.test(c)) {
        const s = i;
        while (i < code.length && /[0-9._]/.test(code[i])) i++;
        push(code.slice(s, i), 4);
        continue;
      }

      if (/[a-zA-Z_$]/.test(c)) {
        const s = i;
        while (i < code.length && isIdentifier(code[i])) i++;
        const word = code.slice(s, i);

        let type = 0;
        if (keywords.has(word)) {
          type = 1;
        } else if (lang.toLowerCase() === "css") {
          let j = i;
          while (j < code.length && /\s/.test(code[j])) j++;
          if (code[j] === ":") type = 1;
        } else if (lang.toLowerCase() === "html") {
          let p = s - 1;
          while (p >= 0 && /\s/.test(code[p])) p--;
          if (code[p] === "<" || (code[p] === "/" && code[p - 1] === "<")) {
            type = 1;
          }
        }

        if (type === 0) {
          let j = i;
          while (j < code.length && /\s/.test(code[j])) j++;
          if (code[j] === "(") type = 2;
        }

        push(word, type);
        continue;
      }

      push(c, 0);
      i++;
    }

    return {
      codeBlock: tokens,
      unified_codeBlock: tokens.map((t) => ({
        content: t.codeContent,
        type: TYPE_MAP[t.highlightType],
      })),
    };
  }

  /**
   * Convert a 2-D string array (header + rows) into table metadata. Cells run
   * through extractIE so hyperlink / citation / latex syntax is preserved as
   * `markdown_cells` inline entities.
   * @param {string[][]} arr
   * @param {{hyperlink?: boolean, citation?: boolean, latex?: boolean}} [opts]
   */
  static toTableMetadata(arr, { hyperlink = true, citation = true, latex = true } = {}) {
    if (
      !Array.isArray(arr) ||
      !arr.every(
        (row) => Array.isArray(row) && row.every((cell) => typeof cell === "string"),
      )
    ) {
      throw new TypeError("Table must be a nested array of strings");
    }
    if (arr.length < 1) throw new Error("Table needs at least a header row");

    const [header, ...rows] = arr;
    const maxLen = Math.max(header.length, ...rows.map((r) => r.length));
    const normalize = (r) => [...r, ...Array(maxLen - r.length).fill("")];

    const unified_rows = [
      { is_header: true, cells: normalize(header) },
      ...rows.map((r) => ({ is_header: false, cells: normalize(r) })),
    ].map((row) => {
      const markdown_cells = row.cells.map((cell) => {
        const extracted = extractIE(cell, { hyperlink, citation, latex });
        return {
          text: extracted.text,
          ...(extracted.inline_entities.length
            ? { inline_entities: extracted.inline_entities }
            : {}),
        };
      });

      return {
        ...row,
        ...(markdown_cells.some((c) => c.inline_entities?.length)
          ? { markdown_cells }
          : {}),
      };
    });

    const rowsMeta = unified_rows.map((r) => ({
      items: r.cells,
      ...(r.is_header ? { isHeading: true } : {}),
    }));

    return { title: "", rows: rowsMeta, unified_rows };
  }
}

/**
 * Alias for {@link AIRich}. Capital `I` and lowercase `l` are
 * indistinguishable in many phone fonts, so `AlRich` resolves to the same
 * class.
 */
export const AlRich = AIRich;

export default {
  VERSION,
  Button,
  Ad,
  Shop,
  ButtonV2,
  TemplateButton,
  Carousel,
  AIRich,
  AlRich,
  Toolkit,
};
