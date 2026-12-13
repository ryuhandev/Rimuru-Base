/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 */

import fs from "node:fs";
import path from "node:path";
import pino from "pino";
import config from "./config.js";
import { Rimuru } from "./app/client.js";
import { getFile } from "./app/utils/data.js";
import { Handler } from "./app/handler.js";
import { canonicalOwner } from "./app/manager/user.js";
import { phoneDigits } from "./app/utils/identity.js";
import pen from "./app/utils/logger.js";
import { StoreJson } from "./app/database/store.js";
import * as cli from "./app/utils/cli.js";

const VERSION = "1.0.0";

/* ── crash guards ─────────────────────────────────────────────────────────────
 * One malformed message, one failing download or one bad database row must not
 * take the whole bot down: the host then reports an internal error and every
 * session is lost. Both handlers log and keep the process alive; anything truly
 * fatal still exits through the reconnect logic in app/client.js.
 */
process.on("unhandledRejection", (reason) => {
  pen.Error("unhandledRejection", reason);
});

process.on("uncaughtException", (error) => {
  pen.Error("uncaughtException", error);
});



function cliArg(name) {
  const pre = `--${name}=`;
  for (const a of process.argv.slice(2)) {
    if (a.startsWith(pre)) return a.slice(pre.length);
  }
  return "";
}

function sessionRegistered(sessionDir) {
  try {
    const raw = fs.readFileSync(path.join(sessionDir, "creds.json"), "utf8");
    const creds = JSON.parse(raw);
    return !!creds.registered;
  } catch {
    return false;
  }
}

/**
 * International digits for any phone input: `0883…` → `62883…`, `+62 883…` →
 * `62883…`. WhatsApp only accepts the international form.
 * @param {string} v
 * @returns {string}
 */
function cleanPhone(v) {
  return phoneDigits(v);
}

async function resolvePhone() {
  const fromArg = cleanPhone(cliArg("phone") || process.env.BOT_PHONE);
  if (fromArg.length >= 8) return { phone: fromArg, how: "arg/env" };

  if (sessionRegistered(config.session)) {
    return { phone: cleanPhone(config.phone), how: "session" };
  }

  const defPhone = cleanPhone(config.phone);
  if (!process.stdin.isTTY) {
    if (defPhone.length >= 8) return { phone: defPhone, how: "config" };
    throw new Error(
      "No phone available: set config.phone, BOT_PHONE env, or --phone= (non-interactive terminal).",
    );
  }

  const phone = await cli.askPhone(defPhone);
  return { phone, how: defPhone === phone ? "config" : "prompt" };
}

async function main() {
  cli.clear();
  cli.banner(`WhatsApp Bot  •  v${VERSION}`);

  /* ---------- phone ---------- */
  const { phone, how } = await resolvePhone();
  const owners = [...(config.owners || [])];
  /* the bot's own number is an owner too — compared in the same form, so
   * `0852…` in the config and `62852…` from the session are not duplicated */
  if (phone && !owners.some((v) => cleanPhone(v) === phone)) {
    owners.push(phone);
  }
  /* canonicalOwner keeps a jid that was already written in the config intact
   * and turns a bare number into `@s.whatsapp.net`; it also drops entries that
   * are not usable, so `owners` can never end up as ["@s.whatsapp.net"]. */
  const ownerJids = owners.map((v) => canonicalOwner(v)).filter(Boolean);

  cli.panel("session", [
    `nomor   : ${phone || "-"}`,
    `sumber  : ${how}`,
    `metode  : ${config.method}`,
    `prefix  : ${(config.prefix || []).join(" ")}`,
  ], "cyan");

  /* ---------- plugins ---------- */
  const handler = new Handler({
    pluginDir: path.resolve(`${process.cwd()}/${config.moduleDir}`),
    prefix: config.prefix,
    pen: cli.penFromEnv("hand"),
    groupCache: new StoreJson({
      saveName: getFile("group_metadata.json"),
      autoSave: true,
    }),
    contactCache: new StoreJson({
      saveName: getFile("contacts.json"),
      autoSave: true,
    }),
    timerCache: new StoreJson({
      saveName: getFile("timer.json"),
      autoSave: true,
    }),
    userManagerOptions: {
      owners: ownerJids,
    },
  });

  /* ── database hygiene ────────────────────────────────────────────────
   * A crashed write from an older build could leave a `null` entry in
   * user.json; one such entry used to break `.status`, `.whois`, `.c` and
   * every new registration at once. Clean it before the socket opens. */
  try {
    const repaired = handler.userManager.repair?.();
    if (repaired?.removed) {
      cli.info(
        `database user dibersihkan: ${repaired.removed} baris rusak dibuang, ${repaired.assigned} id diberikan`,
      );
    }
  } catch (e) {
    cli.fail(`gagal memeriksa database user: ${e?.message ?? e}`);
  }

  cli.line("");
  cli.section("plugins");
  handler.onScanProgress = (info) => {
    if (info.finished) {
      cli.progressDone();
      return;
    }
    cli.progress(info.done, info.total, info.file);
  };
  await handler.waitReady();
  handler.onScanProgress = null;
  cli.progressDone();
  cli.sectionEnd();

  const failed = handler.failedPlugins || [];
  const loadedFiles = handler.scanTotal - failed.length;
  cli.line("");
  cli.panel("ringkasan", [
    `plugin files : ${loadedFiles}/${handler.scanTotal} ok`,
    `commands     : ${handler.cmds.size}`,
    `listeners    : ${handler.listens.size}`,
    failed.length ? `gagal        : ${failed.length} (detail di bawah)` : "gagal        : tidak ada",
  ], failed.length ? "yellow" : "green");

  for (const f of failed) {
    cli.line("");
    cli.panel(`gagal: ${String(f.file).split("/").pop()}`, [
      `file  : ${f.file}`,
      `error : ${f.error}`,
      f.at ? `di    : ${f.at}` : "",
    ].filter(Boolean), "red");
  }

  /* ---------- connect ---------- */
  cli.line("");
  cli.info("menghubungkan ke WhatsApp...");

  const wea = new Rimuru({
    dataDir: config.dataDir,
    phone,
    method: config.method,
    session: config.session,
    browser: ["Ubuntu", "Chrome", "20.0.04"],
    handler,
    socketOptions: {
      logger: pino({ level: "silent" }),
    },
    retry: config.retry,
  });

  try {
    await wea.connect();
  } catch (e) {
    pen.Error(e);
    await wea.connect();
  }
}

main().catch((e) => {
  console.error(e?.message || e);
  process.exit(1);
});
