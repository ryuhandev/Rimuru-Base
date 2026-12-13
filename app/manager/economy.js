/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 */

import { dbCore } from "../database/core.js";
import { MAX_LEVEL, requiredExp, rollDrop } from "../utils/leveling.js";

/** Flat tax on every `.pay` transfer (indonesian PPN-style rate). */
export const PAY_TAX_RATE = 15.5;

export class EconomyManager {
    /**
     * @param {import('./user.js').UserManager} userManager
     */
    constructor(userManager) {
        this.userManager = userManager;
    }

    /**
     * @param {number} level
     * @returns {number}
     */
    getRequiredExp(level) {
        /* Steep curve from app/utils/leveling.js: 150 at level 1, ~2.8k at 5,
         * ~25k at 20, hard cap at MAX_LEVEL. */
        return requiredExp(level);
    }

    /**
     * Roll one chat drop (random yen + random exp), scaled by trust.
     * @param {string} jid
     * @returns {{yen: number, exp: number, jackpot: boolean, levelUp: boolean, newLevel: number}}
     */
    rollChatDrop(jid) {
        const user = this.userManager.getUser(jid);
        if (!user) return { yen: 0, exp: 0, jackpot: false, levelUp: false, newLevel: 0 };

        const drop = rollDrop({ trust: user.trust, level: user.level });
        if (drop.yen > 0) this.addYen(jid, drop.yen);
        const { levelUp, newLevel } = drop.exp > 0
            ? this.addExp(jid, drop.exp)
            : { levelUp: false, newLevel: user.level || 1 };

        return { ...drop, levelUp, newLevel };
    }

    /**
     * @param {string} jid
     * @param {number} amount
     * @returns {{levelUp: boolean, newLevel: number}}
     */
    addExp(jid, amount) {
        const user = this.userManager.getUser(jid);
        if (!user) return { levelUp: false, newLevel: 0 };

        let xp = (user.xp || 0) + amount;
        let level = user.level || 1;
        let levelUp = false;

        while (level < MAX_LEVEL && xp >= this.getRequiredExp(level)) {
            xp -= this.getRequiredExp(level);
            level++;
            levelUp = true;
        }
        /* at the cap, exp stops accumulating instead of overflowing forever */
        if (level >= MAX_LEVEL) xp = Math.min(xp, this.getRequiredExp(MAX_LEVEL));

        this.userManager.updateUser(jid, { xp, level });
        return { levelUp, newLevel: level };
    }

    /**
     * @param {string} jid
     * @param {number} amount
     */
    addYen(jid, amount) {
        const user = this.userManager.getUser(jid);
        if (!user) return;
        /* 4 decimals: chat drops can be as small as 0.005 yen */
        const yen = Math.max(0, Math.round(((user.yen || 0) + amount) * 10_000) / 10_000);
        this.userManager.updateUser(jid, { yen });
        return yen;
    }

    /**
     * @param {string} jid
     * @returns {number}
     */
    getTaxRate() {
        /* flat rate for .pay — the same for everyone, so the amount a receiver
         * gets is predictable: 100 yen transferred always arrives as 84.50. */
        return PAY_TAX_RATE;
    }

    /**
     * @param {string} jid
     * @returns {number}
     */
    getNetWorth(jid) {
        const user = this.userManager.getUser(jid);
        if (!user) return 0;

        const yen = user.yen || 0;
        
        // Sum inventory value (simplified prices for now)
        const inventoryRows = dbCore.all("SELECT rarity FROM inventory WHERE owner_id = ?", jid);
        const itemValue = inventoryRows.reduce((acc, row) => {
            const prices = { 6: 100, 5: 50, 4: 25, 3: 10, 2: 9, 1: 3 };
            return acc + (prices[row.rarity] || 0);
        }, 0);

        // Sum stocks value (placeholder, real stocks logic later)
        const portfolioRows = dbCore.all("SELECT symbol, amount FROM stocks_portfolio WHERE user_id = ?", jid);
        // Simplified: 1 stock = 1 yen for now
        const stocksValue = portfolioRows.reduce((acc, row) => acc + row.amount, 0);

        return yen + itemValue + stocksValue;
    }

    /**
     * Format large numbers with commas
     * @param {number} num
     * @returns {string}
     */
    formatNumber(num) {
        return num.toLocaleString('en-US');
    }

    /**
     * Format yen to 2 decimal places
     * @param {number} amount
     * @returns {string}
     */
    formatYen(amount) {
        return amount.toFixed(2);
    }
}
