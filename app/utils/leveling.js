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
 * LEVELING, DROPS AND RACES
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * The progression system is deliberately gacha-like: chatting does not pay a
 * fixed amount, it *rolls a drop*. Every {@link CHAT_PER_DROP} counted messages
 * a user gets one roll:
 *
 * yen a weighted roll between 0.005 and 0.20 (the 0.01 average is only
 *           the middle of the curve, not a guarantee)
 * exp 8 to 40, also weighted
 *
 * The level curve is steep on purpose ("tidak mudah ditamatkan"): level 10 is a
 * few thousand messages away, level 50 is a long-term goal, and level 100 is a
 * hard cap so the numbers stay sane.
 *
 * Races are shared with `.rein` (reincarnation): each race has a rarity tier and
 * a base weight, and more levels = more luck for the rare tiers.
 */

/** counted messages needed for one drop roll. */
export const CHAT_PER_DROP = 10;

/** hard level cap. */
export const MAX_LEVEL = 100;

/** races are grouped by rarity; index 0 = most common. */
export const RARITY = [
  { tier: 1, key: "common", label: "Common" },
  { tier: 2, key: "uncommon", label: "Uncommon" },
  { tier: 3, key: "rare", label: "Rare" },
  { tier: 4, key: "epic", label: "Epic" },
  { tier: 5, key: "legendary", label: "Legendary" },
  { tier: 6, key: "mythic", label: "Mythic" },
];

/**
 * Race table. `weight` is the base pull weight at level 5 with zero luck, so
 * the numbers read the same as the old `.rein` table.
 * @type {{name: string, tier: number, weight: number}[]}
 */
export const RACES = [
  { name: "Goblin", tier: 1, weight: 86.3 },
  { name: "Human", tier: 1, weight: 75.2 },
  { name: "Orc", tier: 1, weight: 66.8 },
  { name: "Dwarf", tier: 1, weight: 58.0 },
  { name: "Piscisian", tier: 2, weight: 27.0 },
  { name: "Terrestian", tier: 2, weight: 26.7 },
  { name: "Avian", tier: 2, weight: 26.3 },
  { name: "Ogre", tier: 2, weight: 26.2 },
  { name: "Elf", tier: 2, weight: 24.0 },
  { name: "Golem", tier: 3, weight: 18.4 },
  { name: "Wild Spirit", tier: 3, weight: 12.0 },
  { name: "Dragonian", tier: 4, weight: 7.5 },
  { name: "Demon", tier: 5, weight: 3.3 },
  { name: "Angel", tier: 5, weight: 2.8 },
  { name: "Demigod", tier: 6, weight: 0.01 },
];

/** reincarnation requirements. */
export const REIN = {
  minLevel: 5,
  cost: 2.0,
};

/**
 * Message types that are NOT a chat message: they must never earn exp/yen or
 * affect trust. Keeping the list next to the leveling rules means the handler
 * and the stats listener cannot drift apart.
 */
export const NON_CHAT_TYPES = new Set([
  "stickerMessage",
  "pollCreationMessage",
  "pollCreationMessageV2",
  "pollCreationMessageV3",
  "pollUpdateMessage",
  "pollResultSnapshotMessage",
  "reactionMessage",
  "protocolMessage",
  "senderKeyDistributionMessage",
  "messageContextInfo",
  "buttonsResponseMessage",
  "listResponseMessage",
  "templateButtonReplyMessage",
  "interactiveResponseMessage",
  "keepInChatMessage",
  "requestPhoneNumberMessage",
  "albumMessage",
  "ptvMessage",
  "editedMessage",
]);

/**
 * Whether a message type counts as chatting (text or media with a caption).
 * @param {string} [type]
 * @returns {boolean}
 */
export function isChatType(type) {
  if (!type) return false;
  return !NON_CHAT_TYPES.has(type);
}

/**
 * The announcement shown when somebody levels up.
 * The nickname is the one from the status card; WhatsApp renders the triple
 * asterisks as bold-italic.
 *
 * @param {string} name
 * @param {number} level
 * @returns {string}
 */
export function levelUpMessage(name, level) {
  const clean = String(name || "player")
    .replace(/[*_~`]/g, "")
    .trim()
    .slice(0, 40) || "player";
  return `Congratulations ***${clean}*** level ${level}!`;
}

/* ─────────────────────────── level curve ─────────────────────────── */

/**
 * EXP required to go from `level` to `level + 1`.
 *
 * Steep by design: 150 at level 1, ~2.8k at level 5, ~25k at level 20,
 * ~700k at level 100. Together with a ~16 exp average drop this means level 5
 * is reachable in a few days of real chatting while level 50 is a project.
 *
 * @param {number} level 1-based
 * @returns {number}
 */
export function requiredExp(level) {
  const lv = Math.max(1, Math.floor(Number(level) || 1));
  /* 100·L^1.8 grows fast but stays smooth; +50·L keeps early levels moving */
  return Math.round(100 * lv ** 1.8 + 50 * lv);
}

/**
 * Total exp needed to reach `level` from level 1 (used by `.rein`/`.dash`).
 * @param {number} level
 * @returns {number}
 */
export function totalExpTo(level) {
  let total = 0;
  for (let i = 1; i < Math.max(1, level); i++) total += requiredExp(i);
  return total;
}

/* ─────────────────────────── drops ─────────────────────────── */

/** Weighted pick helper: entries are `[value, weight]`. */
function weighted(entries, random = Math.random) {
  const total = entries.reduce((acc, [, w]) => acc + w, 0);
  /* `random` is a function: calling it is what makes the roll a roll */
  let roll = random() * total;
  for (const [value, weight] of entries) {
    roll -= weight;
    if (roll < 0) return value;
  }
  return entries[entries.length - 1][0];
}

/** uniform float in [min, max] rounded to 4 decimals */
function between(min, max, random = Math.random) {
  return Math.round((min + random() * (max - min)) * 10_000) / 10_000;
}

/**
 * Yen table. Average lands around 0.010 but every roll is different, and the
 * 0.2% "jackpot" keeps long grinds from feeling flat.
 * @type {[ [number, number], number ][]}
 */
const YEN_TABLE = [
  [[0.005, 0.01], 55],
  [[0.01, 0.02], 30],
  [[0.02, 0.05], 12],
  [[0.05, 0.08], 2.8],
  [[0.08, 0.2], 0.2],
];

const EXP_TABLE = [
  [[8, 14], 46],
  [[14, 22], 32],
  [[22, 30], 16],
  [[30, 40], 6],
];

/**
 * Roll one drop for a counted chat message.
 *
 * The result is scaled by trust: a user below the trust gate earns nothing
 * until they behave again, which is the whole point of the trust factor.
 *
 * @param {{trust?: number, level?: number, random?: () => number}} [options]
 * @returns {{yen: number, exp: number, jackpot: boolean, scale: number}}
 */
export function rollDrop(options = {}) {
  const random = options.random ?? Math.random;
  const trust = Number(options.trust ?? 100);
  const level = Math.max(1, Number(options.level ?? 1));

  /* trust multiplier: full reward only for trusted users */
  const scale = trust >= 80 ? 1 : trust >= 60 ? 0.85 : trust >= 40 ? 0.6 : 0;

  if (scale === 0) return { yen: 0, exp: 0, jackpot: false, scale };

  const [yMin, yMax] = weighted(YEN_TABLE, random);
  const yen = Math.round(between(yMin, yMax, random) * scale * 10_000) / 10_000;

  const [eMin, eMax] = weighted(EXP_TABLE, random);
  /* a small level bonus keeps late-game grinding from stalling completely */
  const levelBonus = 1 + Math.min(0.5, level * 0.005);
  const exp = Math.round(between(eMin, eMax, random) * scale * levelBonus);

  return { yen, exp, jackpot: yen >= 0.08, scale };
}

/* ─────────────────────────── races ─────────────────────────── */

/**
 * Luck points for a user: +1 per level above the reincarnation requirement and
 * +0.5 per past reincarnation (a soft pity for long-term players).
 *
 * @param {{level?: number, reincarnations?: number}} user
 * @returns {number}
 */
export function luckOf(user = {}) {
  const level = Math.max(0, Number(user.level ?? 1) - REIN.minLevel);
  const reins = Math.max(0, Number(user.reincarnations ?? 0));
  return level + reins * 0.5;
}

/**
 * Adjust the base weights by luck.
 *
 * Rare tiers get multiplied up, common tiers get pushed down, and the shift is
 * smooth so no race ever becomes guaranteed or impossible.
 *
 * @param {number} luck
 * @returns {{name: string, tier: number, weight: number, chance: number}[]}
 */
export function raceOdds(luck = 0) {
  const l = Math.max(0, Number(luck) || 0);

  const adjusted = RACES.map((race) => {
    let weight = race.weight;
    if (race.tier >= 3) weight *= 1 + l * (race.tier - 2) * 0.045;
    else weight /= 1 + l * 0.03;
    return { ...race, weight: Math.max(0.005, weight) };
  });

  const total = adjusted.reduce((acc, r) => acc + r.weight, 0);
  return adjusted.map((r) => ({ ...r, chance: (r.weight / total) * 100 }));
}

/**
 * Roll a new race.
 *
 * @param {{level?: number, reincarnations?: number, random?: () => number, exclude?: string}} options
 * @returns {{race: string, tier: number, chance: number, luck: number, upgraded: boolean}}
 */
export function rollRace(options = {}) {
  const random = options.random ?? Math.random;
  const luck = luckOf(options);
  const odds = raceOdds(luck);

  /* rolling your current race is allowed but flagged, so `.rein` can reroll */
  const pool = odds;
  const total = pool.reduce((acc, r) => acc + r.weight, 0);
  let roll = random() * total;
  let picked = pool[0];
  for (const entry of pool) {
    roll -= entry.weight;
    if (roll < 0) {
      picked = entry;
      break;
    }
  }

  return {
    race: picked.name,
    tier: picked.tier,
    chance: picked.chance,
    luck,
    upgraded: options.exclude ? picked.name !== options.exclude : true,
  };
}

/** Human label for a rarity tier. */
export function rarityLabel(tier) {
  return RARITY.find((r) => r.tier === tier)?.label ?? "Common";
}

/**
 * The rarest race a user can currently roll, with its chance — used by `.rein`
 * to show the odds honestly.
 *
 * @param {number} luck
 * @returns {{name: string, chance: number}}
 */
export function rarestOdds(luck) {
  const odds = raceOdds(luck);
  const best = odds.reduce((a, b) => (b.tier > a.tier ? b : a), odds[0]);
  return { name: best.name, chance: best.chance };
}

export default {
  CHAT_PER_DROP,
  MAX_LEVEL,
  RACES,
  RARITY,
  REIN,
  requiredExp,
  totalExpTo,
  rollDrop,
  rollRace,
  raceOdds,
  luckOf,
  rarityLabel,
  rarestOdds,
};
