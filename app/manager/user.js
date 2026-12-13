/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 */

import { nameToLevel, Role, RoleLevel, rolesEnough } from "../utils/roles.js";
import {
  canonicalJid,
  isPn,
  linkIdentity,
  normalizeJid,
  phoneDigits,
  userPart,
} from "../utils/identity.js";
import { StoreJson } from "../database/store.js";


/**
 * Owners may be configured as a bare number ("628xx"), a jid
 * ("628xx@s.whatsapp.net") or even a LID. Everything is stored in the
 * phone-number form so `isOwner` has exactly one thing to compare against.
 *
 * @param {string} value
 * @returns {string} normalized owner jid, "" when unusable
 */
export function canonicalOwner(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";

  if (raw.includes("@")) {
    const id = normalizeJid(raw);
    if (isPn(id)) {
      /* an owner typed as `0883…@s.whatsapp.net` still has to become `62883…` */
      const digits = phoneDigits(userPart(id));
      return digits ? `${digits}@s.whatsapp.net` : id;
    }
    /* a LID owner is only usable once the mapping is known */
    return canonicalJid(id);
  }

  /* bare number, national (`0883…`) or international (`62883…`) form */
  const digits = phoneDigits(raw);
  return digits ? `${digits}@s.whatsapp.net` : "";
}

/**
 * A stored row has to be a plain object. Older builds (and a few crashed
 * writes) left `null` / string entries in `user.json`; reading one of those as
 * if it were an account is what took `.status`, `.whois`, `.c` and every new
 * registration down at once.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isRow(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** does this jid look like one of the configured owners? */
function ownerMatch(owners, jid) {
  const id = canonicalJid(jid);
  if (!id) return false;
  if (owners.includes(id)) return true;

  const number = phoneDigits(userPart(id)) || userPart(id);
  if (!number) return false;

  /* compare the bare number as well: a config entry written without the
   * server part — or in the national `0883…` form — must still match */
  return owners.some((owner) => {
    const candidate = phoneDigits(userPart(owner)) || userPart(owner);
    return candidate === number;
  });
}

/**
 * Remove GUEST role from array when a higher role exists.
 * Ensures roles array stays clean (no ghost GUEST alongside real roles).
 * @param {string[]} roles
 * @returns {string[]}
 */
function cleanRoles(roles) {
  if (!Array.isArray(roles) || roles.length === 0) return [Role.GUEST];
  const hasHigherRole = roles.some(
    (r) => (RoleLevel[r] ?? 0) > RoleLevel[Role.GUEST],
  );
  if (hasHigherRole) {
    const filtered = roles.filter((r) => r !== Role.GUEST);
    return filtered.length > 0 ? [...new Set(filtered)] : [Role.GUEST];
  }
  return [...new Set(roles)];
}

/**
 * @typedef {Object} User
 * @property {string} [name]
 * @property {string} [bio]
 * @property {string} [jid]
 * @property {string} [lid]
 * @property {Role[]} roles
 * @property {number} xp
 * @property {number} level
 * @property {Record<string, number>} stats
 * @property {string} [lang]
 * @property {boolean} [banned]
 * @property {number} [bannedAt]
 * @property {number} addedAt
 */

export class UserManager {
  /**
   * @param {{saveName?: string, owners?: string[]}} options
   */
  constructor({ saveName = "user.json", owners = [] }) {
    this.storage = new StoreJson({
      saveName: saveName,
      autoSave: true,
      autoLoad: true,
    });

    /** @type {string[]} normalized owner jids (phone-number form) */
    this.owners = [...new Set((owners ?? []).map((owner) => canonicalOwner(owner)).filter(Boolean))];

    /** @type {string|null} the bot's own number — never stored as a user */
    this.botJid = null;
  }

  /**
   * Remember the bot's own jid so it can never be written into the user
   * database. Called once the socket is up (`handler.attach`).
   * @param {string} jid
   */
  setBotJid(jid) {
    const id = canonicalJid(jid ?? "");
    this.botJid = id || null;
  }

  /**
   * @param {string} jid
   * @returns {boolean}
   */
  isBot(jid) {
    if (!this.botJid) return false;
    return canonicalJid(jid ?? "") === canonicalJid(this.botJid);
  }

  /**
   * Is this jid actually stored?
   *
   * `getUser()` builds a default profile object even for somebody who is not
   * in the database (it is how commands get sane defaults), so it cannot be
   * used to answer "is this account registered?". This can.
   *
   * @param {string} jid
   * @returns {boolean}
   */
  /**
   * Find the stored row for a LID that the identity cache does not know yet —
   * every row that was linked once carries its `lid`, so ownership and stats
   * keep working after a restart.
   *
   * @param {string} lid
   * @returns {string} the row key, "" when unknown
   */
  rowKeyForLid(lid) {
    const id = normalizeJid(lid);
    if (!id) return "";
    const data = this.storage?.data ?? {};
    if (data[id]) return id;
    for (const key of Object.keys(data)) {
      if (normalizeJid(data[key]?.lid ?? "") === id) return key;
    }
    return "";
  }

  /**
   * The row key that actually holds this account.
   *
   * A LID may be stored either as its own key or as the `lid` field of the
   * phone-number row; both must end up on the same key, otherwise every count
   * and every public id drifts.
   *
   * @param {string} jid
   * @returns {string} "" when unknown
   */
  keyOf(jid) {
    const id = canonicalJid(jid ?? "");
    if (!id) return "";
    if (this.storage.get(id)) return id;
    if (id.endsWith("@lid")) return this.rowKeyForLid(id);
    return "";
  }

  /**
   * Assign a stable public id to every account that does not have one yet.
   *
   * The id used to be the position of the jid inside the store, so deleting
   * one account shifted everybody else's id and `.whois #2` showed a different
   * person. Ids are now stored on the row. Existing databases keep their
   * current numbering because missing ids are handed out in insertion order.
   */
  repair() {
    const data = this.storage?.data;
    if (!data) return { removed: 0, assigned: 0 };

    let removed = 0;
    for (const key of Object.keys(data)) {
      /* a broken entry carries no account — drop it instead of crashing on
       * every single command from now on */
      if (!isRow(data[key])) {
        delete data[key];
        removed++;
      }
    }

    const keys = Object.keys(data);
    let max = 0;
    for (const key of keys) {
      const id = data[key].id;
      if (Number.isInteger(id) && id > max) max = id;
    }

    let assigned = 0;
    for (const key of keys) {
      const id = data[key].id;
      if (!Number.isInteger(id) || id < 1) {
        data[key].id = ++max;
        assigned++;
      }
    }

    return { removed, assigned };
  }

  ensureIds() {
    try {
      this.repair();
    } catch (e) {
      /* ids are a convenience: never let them break the whole bot */
      console.error("[user] ensureIds failed:", e?.message ?? e);
    }
  }

  /**
   * Public account id (`#1`, `#2`, …) — stable for the lifetime of the account.
   *
   * @param {string} jid
   * @returns {number} 0 when the account is not stored
   */
  stableId(jid) {
    try {
      const key = this.keyOf(jid);
      if (!key) return 0;
      let row = this.storage.get(key);
      if (!isRow(row)) return 0;
      if (Number.isInteger(row.id) && row.id > 0) return row.id;
      this.ensureIds();
      row = this.storage.get(key);
      return isRow(row) && Number.isInteger(row.id) ? row.id : 0;
    } catch {
      return 0;
    }
  }

  /**
   * Reverse of {@link stableId}.
   *
   * @param {number|string} id
   * @returns {string} the row key, "" when unknown
   */
  jidById(id) {
    const wanted = Number(id);
    if (!Number.isInteger(wanted) || wanted < 1) return "";
    try {
      this.ensureIds();
      const data = this.storage?.data ?? {};
      for (const key of Object.keys(data)) {
        if (isRow(data[key]) && data[key].id === wanted) return key;
      }
    } catch {}
    return "";
  }

  /**
   * Next free public id.
   * @returns {number}
   */
  nextId() {
    this.ensureIds();
    let max = 0;
    for (const key of Object.keys(this.storage?.data ?? {})) {
      const id = this.storage.data[key]?.id;
      if (Number.isInteger(id) && id > max) max = id;
    }
    return max + 1;
  }

  hasUser(jid) {
    const id = canonicalJid(jid ?? "");
    if (!id) return false;
    if (this.storage.has(id)) return true;
    return id.endsWith("@lid") && Boolean(this.rowKeyForLid(id));
  }

  /**
   * Number of accounts in the database.
   * @returns {number}
   */
  count() {
    return Object.keys(this.storage?.data ?? {}).length;
  }

  /**
   * Clear all user data
   */
  clear() {
    this.storage?.clear();
  }

  /**
   * Add owner id
   * @param {...string} jids
   */
  addOwners(...jids) {
    if (jids)
      jids.forEach((jid) => {
        jid = canonicalOwner(jid) || canonicalJid(jid);
        if (!this.owners?.includes(jid)) this.owners?.push(jid);
        const user = this.getUser(jid);
        if (user) {
          if (!user.roles.includes(Role.OWNER)) {
            user.roles.push(Role.OWNER);
          }
          // Remove GUEST when a higher role is present
          user.roles = cleanRoles(user.roles);
          this.updateUser(jid, user);
        }
      });
  }

  /**
   * Check if jid are owner
   * @param {string} jid
   * @returns {boolean}
   */
  isOwner(jid) {
    const id = canonicalJid(jid);
    if (!id) return false;

    /* a LID whose mapping is unknown still counts when it owns a user row with
     * the OWNER role — that row was written while the mapping was known */
    const key = id.endsWith("@lid") && !this.storage.get(id)
      ? this.rowKeyForLid(id)
      : id;
    const user = this.getUser(key || id);
    if (user?.roles?.includes(Role.OWNER)) return true;
    if (key && ownerMatch(this.owners ?? [], key)) return true;

    return ownerMatch(this.owners ?? [], id);
  }

  /**
   * Learn that a LID and a phone number are the same person, then merge any
   * row that was created for the LID into the phone-number row so one person
   * never occupies two slots in `.status` / `.whois`.
   *
   * @param {string} lid
   * @param {string} pn
   * @returns {{lid: string, pn: string}|null}
   */
  linkIdentity(lid, pn) {
    const pair = linkIdentity(lid, pn);
    if (!pair) return null;

    const lidRow = this.storage.get(pair.lid);
    if (lidRow) {
      const pnRow = this.storage.get(pair.pn);
      if (!pnRow) {
        /* nothing to merge: just move the row to its phone-number key */
        this.storage.set(pair.pn, { ...lidRow, jid: pair.pn, lid: pair.lid });
      } else {
        /* keep the older account (addedAt) and the higher stats */
        const keepLidRole = lidRow.roles?.includes(Role.OWNER);
        const merged = {
          ...pnRow,
          /* the surviving row keeps the id the account was first shown with */
          id: Number.isInteger(pnRow.id)
            ? pnRow.id
            : Number.isInteger(lidRow.id)
              ? lidRow.id
              : 0,
          name: pnRow.name && pnRow.name !== "New User!" ? pnRow.name : lidRow.name,
          xp: Math.max(pnRow.xp ?? 0, lidRow.xp ?? 0),
          level: Math.max(pnRow.level ?? 1, lidRow.level ?? 1),
          stats: {
            ...(lidRow.stats ?? {}),
            ...(pnRow.stats ?? {}),
            messages: Math.max(pnRow.stats?.messages ?? 0, lidRow.stats?.messages ?? 0),
          },
          roles: cleanRoles([...(pnRow.roles ?? []), ...(keepLidRole ? [Role.OWNER] : [])]),
          addedAt: Math.min(pnRow.addedAt ?? Infinity, lidRow.addedAt ?? Infinity) || Date.now(),
        };
        this.storage.set(pair.pn, merged);
      }
      this.storage.delete(pair.lid);
    }

    /* keep the learned LID on the surviving row, so the identity survives a
     * restart even before the socket can map it again */
    const surviving = this.storage.get(pair.pn);
    if (surviving && surviving.lid !== pair.lid) {
      this.storage.set(pair.pn, { ...surviving, lid: pair.lid });
    }

    /* an owner listed in the config keeps the OWNER role even after the merge */
    if (ownerMatch(this.owners ?? [], pair.pn)) {
      const user = this.storage.get(pair.pn);
      if (user && !user.roles?.includes(Role.OWNER)) {
        user.roles = cleanRoles([...(user.roles ?? []), Role.OWNER]);
        this.storage.set(pair.pn, user);
      }
    }

    return pair;
  }

  /**
   * Get user data
   * @param {string} jid
   * @param {boolean} [autoRegister=false]
   * @returns {User|undefined}
   */
  getUser(jid, autoRegister = false) {
    /* one person, one row: a LID is resolved to its phone-number jid when the
     * mapping is known, otherwise it keeps its own key until it is learned */
    jid = canonicalJid(jid);
    if (jid && jid.endsWith("@lid") && !this.storage.get(jid)) {
      const known = this.rowKeyForLid(jid);
      if (known) jid = known;
    }
    if (!jid || jid === "") return;
    /** @type {User} */
    let user = this.storage.get(jid);
    /* a null / string entry is not an account: build a fresh profile for it */
    if (!isRow(user)) user = undefined;

    if (!user) {
      user = {
        name: "New User!",
        xp: 0,
        level: 1,
        yen: 2.00,
        race: "Human",
        trust: 80,
        reincarnations: 0,
        gacha_pulls: 0,
        warn_count: 0,
        achievements_count: 0,
        equipped_achievement: null,
        equipped_title: null,
        stats: {
          messages: 0,
          commands: 0
        },
        lang: undefined,
        roles: [Role.USER],
        banned: false,
        bannedAt: null,
        bannedUntil: null,
        banReason: "",
        addedAt: Date.now(),
        id: 0,
      };

      if (jid?.includes("@lid")) {
        user.lid = jid;
      } else {
        user.jid = jid;
      }

      if (jid && ownerMatch(this.owners ?? [], jid)) {
        user.roles.push(Role.OWNER);
        user.roles = cleanRoles(user.roles);
      }
      
      /* the bot's own number must never become a "user" row */
      if (autoRegister && !this.isBot(jid)) {
        this.ensureIds();
        user.id = this.nextId();
        this.storage.set(jid, user);
      }
    } else {
      /* ── repair an existing row on read ────────────────────────────────
       * A row can end up without roles (older builds wrote GUEST-only or an
       * empty array) and a configured owner can end up without the OWNER role
       * — after a demote, or because the number was added to `config.owners`
       * later. Either state locks the owner out of `.c` and of anything that
       * asks for a role, so it is fixed here instead of asking the user to
       * edit user.json by hand. */
      let changed = false;

      if (!Array.isArray(user.roles) || user.roles.length === 0) {
        user.roles = [Role.USER];
        changed = true;
      }

      if (jid && ownerMatch(this.owners ?? [], jid) && !user.roles.includes(Role.OWNER)) {
        user.roles = cleanRoles([...user.roles, Role.OWNER]);
        changed = true;
      }

      if (changed && !this.isBot(jid)) {
        user.id = this.stableId(jid) || user.id || 0;
        this.storage.set(jid, user);
      }
    }
    return user;
  }

  /**
   * @param {string} jid
   * @param {User} data
   * @returns {User}
   */
  updateUser(jid, data) {
    const id = canonicalJid(jid);
    const user = this.getUser(id);
    const updated = { ...user, ...data };
    // Keep roles array tidy: remove GUEST when a higher role exists
    if (Array.isArray(updated.roles)) {
      updated.roles = cleanRoles(updated.roles);
    }
    if (!this.isBot(id)) this.storage.set(id, updated);
    return updated;
  }

  /**
   * @param {string} jid
   * @returns {number}
   */
  getHighestRoleLevel(jid) {
    const user = this.getUser(jid);
    if (!user?.roles?.length) return RoleLevel[Role.BLOCKED];
    const levels = user?.roles.map((r) => nameToLevel(r) ?? 0);
    return Math.max(...levels);
  }

  /**
   * Check if user has required roles
   * @param {string} jid
   * @param {(number|string)[]} requiredRoles
   * @returns {boolean}
   */
  rolesEnough(jid, requiredRoles) {
    if (!Array.isArray(requiredRoles)) return false;

    const user = this.getUser(jid);
    if (!user?.roles?.length) return false;

    return rolesEnough(user.roles, requiredRoles);
  }
}
