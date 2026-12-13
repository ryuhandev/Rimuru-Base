/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * `.report` — report a GROUP to WhatsApp
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * This is not a "report into the bot's own list": the bot joins the group and
 * sends WhatsApp the same spam-report stanza the official client sends when a
 * user taps "Report" on a group.
 *
 * The wire format comes from the reverse-engineered WhatsApp client
 * (2.26.41.6, `GroupSpamReportRpc` / SMAX `spam` namespace):
 *
 *   <iq type="set" to="s.whatsapp.net" xmlns="spam">
 *     <spam_list jid="<groupJid>" subject="<group name>"
 *                spam_flow="group_info_report"/>
 *   </iq>
 *
 * Notes that shaped the implementation:
 *
 *   - `spam_list` accepts 0..210 `<message>` children. Producing those needs
 *     per-message *reporting tokens* that only the client stores when a message
 *     arrives, so this implementation sends **zero** messages: the report is
 *     about the group itself, which is exactly what `.report` is for.
 *   - `spam_flow` must be one of the client's entry points; `group_info_report`
 *     is the one the client uses from the group info screen.
 *   - `source` is the person who added the reporter to the group (optional).
 *   - `wi_trace_id` is optional telemetry; it is omitted unless supplied.
 *
 * Everything here is pure/injectable so `scripts/test-report.mjs` can assert
 * the exact stanza against a fake socket.
 */

/** groups one account may report inside {@link REPORT_WINDOW}. */
export const REPORT_LIMIT = 3;

/** quota window. */
export const REPORT_WINDOW = 60 * 60 * 1000;

/** WhatsApp's server JID. */
export const S_WA = "s.whatsapp.net";

/** the namespace the report IQ lives in. */
export const SPAM_NS = "spam";

/** entry point reported to WhatsApp (the group info screen). */
export const GROUP_REPORT_FLOW = "group_info_report";

/** WhatsApp invite links look like this. */
const INVITE_RE = /(?:https?:\/\/)?chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9_-]{10,40})/i;

/**
 * Pull the invite code out of whatever the user pasted.
 * @param {string} input
 * @returns {{code: string, url: string}|null}
 */
export function parseInviteLink(input) {
  const text = String(input ?? "").trim();
  if (!text) return null;

  const match = text.match(INVITE_RE);
  if (match) {
    return { code: match[1], url: `https://chat.whatsapp.com/${match[1]}` };
  }

  if (/^[A-Za-z0-9_-]{10,40}$/.test(text)) {
    return { code: text, url: `https://chat.whatsapp.com/${text}` };
  }

  return null;
}

/**
 * A stanza id in the shape the client uses (`n` + hex counter).
 * @param {() => number} [next]
 * @returns {string}
 */
export function stanzaId(next) {
  const value = (next ?? (() => Math.floor(Math.random() * 0xffffffff)))();
  return `n${(value >>> 0).toString(16)}`;
}

/**
 * Build the group report stanza.
 *
 * @param {{
 *   jid: string,
 *   subject?: string,
 *   source?: string,
 *   id?: string,
 *   traceId?: string,
 * }} input
 * @returns {{tag: string, attrs: Record<string, string>, content: any[]}}
 */
export function buildGroupReportNode(input) {
  const attrs = { jid: String(input.jid) };

  /* the group name is what the client puts in `subject`; "" is legal */
  attrs.subject = String(input.subject ?? "");
  if (input.source) attrs.source = String(input.source);
  attrs.spam_flow = GROUP_REPORT_FLOW;
  /* optional telemetry, exactly 24 chars when present */
  if (input.traceId && String(input.traceId).length === 24) {
    attrs.wi_trace_id = String(input.traceId);
  }

  return {
    tag: "iq",
    attrs: {
      id: input.id ?? stanzaId(),
      type: "set",
      to: S_WA,
      xmlns: SPAM_NS,
    },
    content: [{ tag: "spam_list", attrs }],
  };
}

/**
 * Send the report.
 *
 * Baileys rejects the promise when WhatsApp answers with `<iq type="error">`,
 * so a resolved promise means the server accepted the report.
 *
 * @param {any} sock
 * @param {{jid: string, subject?: string, source?: string, id?: string, traceId?: string}} input
 * @returns {Promise<{ok: boolean, node: any, reportId: string|null, error?: string}>}
 */
export async function reportGroupToWhatsApp(sock, input) {
  if (typeof sock?.query !== "function") {
    return {
      ok: false,
      node: null,
      reportId: null,
      error: "socket does not expose query() — update baileys",
    };
  }

  const node = buildGroupReportNode(input);

  try {
    const result = await sock.query(node);
    return { ok: true, node, reportId: reportIdOf(result), result };
  } catch (e) {
    return {
      ok: false,
      node,
      reportId: null,
      error: e?.message ?? String(e),
      result: e?.data ?? null,
    };
  }
}

/**
 * The client's "report + leave" flow returns an id on success; it is optional,
 * so a missing one is not an error.
 * @param {any} result
 * @returns {string|null}
 */
export function reportIdOf(result) {
  const children = Array.isArray(result?.content) ? result.content : [];
  const child = children.find((c) => c?.tag === "report_id");
  const value = child?.content?.toString?.() ?? child?.attrs?.id ?? null;
  return value ? String(value) : null;
}

/**
 * Leave the group after reporting (the client offers this as the "extra
 * action" for groups). Never throws.
 *
 * @param {any} sock
 * @param {string} jid
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
export async function leaveGroup(sock, jid) {
  if (typeof sock?.groupLeave !== "function") {
    return { ok: false, error: "socket does not expose groupLeave()" };
  }
  try {
    await sock.groupLeave(jid);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e?.message ?? String(e) };
  }
}

/**
 * The invite-link / edit-info switches (the `-i` option).
 * Experimental on its own, so each one reports independently.
 * @type {{key: string, label: string, run: (sock: any, jid: string) => Promise<any>}[]}
 */
export const REPORT_SETTINGS = [
  {
    key: "inviteLink",
    label: "Anyone in this group can invite new members using a group link",
    run: (sock, jid) => sock.groupMemberAddMode(jid, "all"),
  },
  {
    key: "editInfo",
    label: "Edit group info",
    run: (sock, jid) => sock.groupSettingUpdate(jid, "unlocked"),
  },
];

/**
 * @param {any} sock
 * @param {string} jid
 * @param {{settings?: typeof REPORT_SETTINGS}} [options]
 * @returns {Promise<{results: {key: string, label: string, ok: boolean, error?: string}[], allOk: boolean}>}
 */
export async function applyReportSettings(sock, jid, options = {}) {
  const settings = options.settings ?? REPORT_SETTINGS;
  const results = [];

  for (const setting of settings) {
    try {
      await setting.run(sock, jid);
      results.push({ key: setting.key, label: setting.label, ok: true });
    } catch (e) {
      results.push({
        key: setting.key,
        label: setting.label,
        ok: false,
        error: e?.message ?? String(e),
      });
    }
  }

  return { results, allOk: results.every((r) => r.ok) };
}

/* ───────────────────────────── quota ───────────────────────────── */

/**
 * @param {Map<string, number[]>} history
 * @param {string} jid
 * @param {number} [now]
 * @returns {{allowed: boolean, used: number, retryInMs: number}}
 */
export function checkQuota(history, jid, now = Date.now()) {
  const stamps = (history.get(jid) ?? []).filter((t) => now - t < REPORT_WINDOW);
  history.set(jid, stamps);

  if (stamps.length < REPORT_LIMIT) {
    return { allowed: true, used: stamps.length, retryInMs: 0 };
  }

  const oldest = Math.min(...stamps);
  return {
    allowed: false,
    used: stamps.length,
    retryInMs: REPORT_WINDOW - (now - oldest),
  };
}

/**
 * @param {Map<string, number[]>} history
 * @param {string} jid
 * @param {number} [now]
 */
export function markQuota(history, jid, now = Date.now()) {
  const stamps = (history.get(jid) ?? []).filter((t) => now - t < REPORT_WINDOW);
  stamps.push(now);
  history.set(jid, stamps);
}

/** @param {Map<string, number[]>} history */
export function resetQuota(history) {
  history.clear();
}

/** the mandatory disclaimer, in one place. */
export const REPORT_DISCLAIMER =
  "Disclaimer: fitur ini experimental. Laporan dikirim lewat protokol WhatsApp yang tidak resmi " +
  "(stanza spam / spam_flow group_info_report), jadi bisa ditolak atau tidak ditindaklanjuti. " +
  "Keputusan akhir tetap di tangan WhatsApp.";

/**
 * Build the reply.
 *
 * @param {{
 *   subject?: string,
 *   jid?: string,
 *   size?: number,
 *   reporter?: string,
 *   report: {ok: boolean, reportId?: string|null, error?: string},
 *   left?: boolean,
 *   leaveError?: string,
 *   settings?: {label: string, ok: boolean, error?: string}[],
 * }} data
 * @returns {string}
 */
export function reportText(data) {
  const lines = ["LAPORAN GRUP KE WHATSAPP (EXPERIMENTAL)", ""];

  lines.push(`Grup: ${data.subject || "(tanpa nama)"}`);
  if (data.jid) lines.push(`ID: ${data.jid}`);
  if (typeof data.size === "number") lines.push(`Anggota: ${data.size}`);
  if (data.reporter) lines.push(`Dilaporkan oleh: ${data.reporter}`);
  lines.push("");

  lines.push(`Laporan ke WhatsApp: ${data.report?.ok ? "terkirim" : "GAGAL"}`);
  if (data.report?.ok && data.report.reportId) {
    lines.push(`Report ID: ${data.report.reportId}`);
  }
  if (!data.report?.ok && data.report?.error) {
    lines.push(`Alasan: ${data.report.error}`);
  }

  if (data.left !== undefined) {
    lines.push(`Bot keluar dari grup: ${data.left ? "ya" : "tidak"}`);
    if (!data.left && data.leaveError) lines.push(`(${data.leaveError})`);
  }

  if (data.settings?.length) {
    lines.push("", "Pengaturan grup:");
    for (const setting of data.settings) {
      lines.push(`- ${setting.label}: ${setting.ok ? "aktif" : "ditolak"}`);
      if (!setting.ok && setting.error) lines.push(`  (${setting.error})`);
    }
  }

  lines.push("", REPORT_DISCLAIMER);
  return lines.join("\n").trim();
}

export default {
  GROUP_REPORT_FLOW,
  REPORT_SETTINGS,
  REPORT_DISCLAIMER,
  applyReportSettings,
  buildGroupReportNode,
  checkQuota,
  leaveGroup,
  markQuota,
  parseInviteLink,
  reportGroupToWhatsApp,
  reportIdOf,
  reportText,
  resetQuota,
  stanzaId,
};
