/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 */

import { rmSync } from "node:fs";
import readline from "node:readline";
import {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  makeWASocket,
  useMultiFileAuthState,
} from "baileys";
import pino from "pino";
import QRCode from "qrcode";
import { useMongoDB } from "./database/mongo.js";
import { usePostgres } from "./database/postgres.js";
import { useSQLite } from "./database/sqlite.js";
import { Events } from "./utils/constants.js";
import { Pen } from "./utils/logger.js";
import { delay } from "./utils/tools.js";
import * as cli from "./utils/cli.js";

/**
 * Ask for input text (interface dibuat saat dipakai, ditutup setelahnya
 * agar tidak bentrok dengan prompt lain di stdin yang sama).
 * @param {string} prompt
 */
function ask(prompt) {
  const question = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolve) => {
    question.question(prompt, (ans) => {
      question.close();
      resolve(ans);
    });
  });
}

/**
 * Use the appropriate store based on the session string
 * @param {string} sessionStr
 * @returns {Promise<{ state:import('baileys').AuthenticationState, saveCreds: () => Promise<void>, clearState: () => Promise<void>, type: string }|undefined> }
 */
export async function useStore(sessionStr) {
  if (!sessionStr) return null;

  if (sessionStr.startsWith("mongodb")) {
    const { state, saveCreds, clearState } = await useMongoDB(sessionStr);
    return { state, saveCreds, clearState, type: "mongodb" };
  } else if (sessionStr.startsWith("postgres")) {
    const { state, saveCreds, clearState } = await usePostgres(sessionStr);
    return { state, saveCreds, clearState, type: "postgres" };
  } else if (sessionStr.includes(".sqlite") || sessionStr.includes(".db")) {
    const { state, saveCreds, clearState } = await useSQLite(sessionStr);
    return { state, saveCreds, clearState, type: "sqlite" };
  } else {
    const { state, saveCreds } = await useMultiFileAuthState(sessionStr);
    return { state, saveCreds, type: "folder" };
  }
}

/**
 * @typedef {Object} Config
 * @property {string} session
 * @property {string} dataDir
 * @property {string} phone
 * @property {'qr' | 'otp'} method
 * @property {import('baileys').WABrowserDescription} browser
 * @property {import('./handler.js').Handler} handler
 * @property {import('baileys').UserFacingSocketConfig} socketOptions
 * @property {boolean} retry
 * @property {import('./utils/logger.js').Pen} pen
 */

/**
 * @class Rimuru
 * @description WhatsApp client class
 */
export class Rimuru {
  /**
   * @param {Config} config
   */
  constructor({
    session,
    dataDir,
    phone,
    method,
    browser,
    handler,
    socketOptions,
    retry,
    pen,
  }) {
    /** @type {import('baileys').WASocket|undefined} */
    this.sock = null;

    /** @type {string} */
    this.session = session;

    /** @type {string} */
    this.dataDir = dataDir;

    /** @type {string} */
    this.phone = phone;

    /** @type {'qr' | 'otp'} */
    this.method = method;

    /** @type {import('baileys').WABrowserDescription} */
    this.browser = browser;

    /** @type {import('./handler.js').Handler} */
    this.handler = handler;

    /** @type {import('baileys').UserFacingSocketConfig} */
    this.socketOptions = socketOptions;

    /** @type {boolean} */
    this.retry = retry;

    /** @type {import('./utils/logger.js').Pen} */
    this.pen = pen ?? new Pen({ prefix: "sys" });

    /** @type {number} */
    this.dateCreated = Date.now();

    /** @type {number} */
    this.dateStarted = 0;
  }

  async connect() {
    await this.handler?.waitReady();

    if (!this.session) throw new Error("session is required");
    this.dateStarted = Date.now();

    /** @type {{ state:import('baileys').AuthenticationState, saveCreds: () => Promise<void>, clearState: () => Promise<void>, type: 'folder' | 'sqlite' | 'mongodb' | 'postgres'} } */
    const { state, saveCreds, clearState, type } = await useStore(this.session);

    /* Fetch latest Baileys version for better compatibility */
    let version = [2, 3000, 1038162681];
    try {
      const latest = await fetchLatestBaileysVersion();
      if (latest?.version) version = latest.version;
    } catch (_) {
      this.pen.Warn("Could not fetch latest Baileys version, using fallback");
    }

    const pinoLogger = pino({ level: "silent" });

    /** @type {import('baileys').UserFacingSocketConfig} */
    const socketOptions = {
      syncFullHistory: false,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, pinoLogger),
      },
      browser: this.browser ? this.browser : Browsers.ubuntu("Edge"),
      logger: pinoLogger,
      version,
      generateHighQualityLinkPreview: true,
      markOnlineOnConnect: true,
      connectTimeoutMs: 60_000,
      keepAliveIntervalMs: 30_000,
      retryRequestDelayMs: 250,
      maxMsgRetryCount: 5,
    };

    if (this.socketOptions) {
      Object.assign(socketOptions, this.socketOptions);
    }

    /** @type {import('baileys').WASocket|undefined} */
    this.sock = makeWASocket(socketOptions);
    if (this.handler) {
      if (this.handler.attach) {
        await this.handler.attach(this);
      }
    }

    this.pen.Debug(
      "Method",
      this.method,
      "Registered",
      state?.creds?.registered,
      "Platform",
      state?.creds?.platform,
    );
    if (
      this.method === "otp" &&
      !state?.creds?.registered &&
      !state?.creds?.platform
    ) {
      this.pen.Debug("Delay for 3000ms before requesting pairing code");
      /* Delay needed for WS handshake */
      await delay(3000);

      let phone = this.phone;
      if (!phone) {
        while (!phone) {
          phone = await ask(`Enter phone (with country code, e.g. 628xxx): `);
          phone = phone?.replace(/[^0-9]/g, "");
          phone = phone?.trim();
          if (!phone || phone === "") this.pen.Error("Invalid phone number");
        }
      } else {
        /* strip non-numeric just in case */
        phone = phone.replace(/[^0-9]/g, "").trim();
      }

      cli.info(`meminta kode pairing untuk ${phone}...`);

      try {
        const code = await this.sock.requestPairingCode(phone);
        if (code) {
          const formatted = code.match(/.{1,4}/g)?.join("-") || code;
          cli.line("");
          cli.panel("pairing", [
            cli.C.bold(cli.C.greenBr(formatted)),
            "buka WhatsApp > Perangkat Tertaut > Tautkan",
            "masukkan kode di atas sebelum kedaluwarsa",
          ], "green");
        } else {
          this.pen.Error("requestPairingCode returned empty — check phone number");
        }
      } catch (e) {
        this.pen.Error("Failed to get pairing code:", e?.message || e);
        this.pen.Warn("Retrying connection in 5s...");
        await delay(5000);
        return this.connect();
      }
    }

    this.sock.ev.on(Events.CONNECTION_UPDATE, async (update) => {
      /* an async listener that throws becomes an unhandled rejection and, in
       * older Node builds, kills the process — the host then shows an internal
       * error. Anything in here is recoverable: log it and keep the socket. */
      try {
        const { connection, lastDisconnect, qr } = update;
        if (qr && this.method === "qr") {
          this.pen.Log(
            "Scan this QR :\n",
            await QRCode.toString(qr, { type: "terminal", small: true }),
          );
        }

        if (connection === "close") {
          const statusCode = lastDisconnect?.error?.output?.statusCode;
          const shouldReconnect =
            statusCode !== DisconnectReason.loggedOut &&
            statusCode !== DisconnectReason.forbidden;
          if (shouldReconnect) {
            if (this.retry) {
              this.pen.Debug(
                Events.CONNECTION_UPDATE,
                "statusCode :",
                statusCode,
                `Reconnecting...`,
              );
              await delay(3000);
              this.connect();
            } else {
              this.pen.Error(
                Events.CONNECTION_UPDATE,
                "statusCode :",
                statusCode,
                "Not retrying.",
              );
            }
          } else if (
            statusCode === DisconnectReason.loggedOut ||
            statusCode === DisconnectReason.forbidden
          ) {
            this.pen.Debug(
              Events.CONNECTION_UPDATE,
              "statusCode :",
              statusCode,
              "Logged out, closing connection",
            );
            try {
              if (clearState) {
                await clearState();
              } else if (type === "folder") {
                rmSync(this.session, { recursive: true });
              }
          } catch (e) {
            this.pen.Error(e);
          } finally {
            this.pen.Warn(
              "statusCode :",
              statusCode,
              "Session terminated. Reconnecting in 5s...",
            );
            setTimeout(() => this.connect(), 5000);
          }
        }
      } else if (connection === "open") {
        cli.line("");
        cli.ok("terhubung ke WhatsApp. Bot siap menerima perintah.");
        }
      } catch (e) {
        this.pen.Error("connection-update", e?.message || e);
      }
    });

    this.sock.ev.on(Events.CREDS_UPDATE, saveCreds);
  }
}
