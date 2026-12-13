/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 */

import { getFile } from "../utils/data.js";
import { createSQLite } from "./store.js";

class DatabaseCore {
    constructor() {
        this.db = null;
        /** false when the driver or the file could not be opened */
        this.available = false;
        this.initError = null;
    }

    /**
     * Open the database and create the tables. A failure here must not take
     * the bot down: the session-backed features simply report "unavailable"
     * and everything else keeps working.
     */
    async init() {
        if (this.db) return;
        try {
            await this.#open();
            this.available = true;
        } catch (e) {
            this.initError = e;
            this.available = false;
            console.error("[db] core database unavailable:", e?.message ?? e);
        }
    }

    async #open() {
        this.db = await createSQLite(getFile("core.sqlite"));
        
        // Sessions table
        this.db.exec(`CREATE TABLE IF NOT EXISTS sessions (
            user_id TEXT,
            type TEXT,
            data TEXT,
            expires_at INTEGER,
            PRIMARY KEY (user_id, type)
        )`);

        // Inventory table
        this.db.exec(`CREATE TABLE IF NOT EXISTS inventory (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner_id TEXT,
            name TEXT,
            rarity INTEGER,
            type TEXT,
            is_locked INTEGER DEFAULT 0,
            pulled_by TEXT
        )`);

        // Trades table
        this.db.exec(`CREATE TABLE IF NOT EXISTS trades (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_a TEXT,
            user_b TEXT,
            item_a_id INTEGER,
            item_b_id INTEGER,
            status TEXT,
            expires_at INTEGER
        )`);

        // Stocks portfolio table
        this.db.exec(`CREATE TABLE IF NOT EXISTS stocks_portfolio (
            user_id TEXT,
            symbol TEXT,
            amount REAL,
            PRIMARY KEY (user_id, symbol)
        )`);

        // Achievements table
        this.db.exec(`CREATE TABLE IF NOT EXISTS achievements (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT,
            achievement_id TEXT
        )`);

        // Redeem codes table
        this.db.exec(`CREATE TABLE IF NOT EXISTS redeem_codes (
            code TEXT PRIMARY KEY,
            reward_type TEXT,
            reward_value REAL,
            max_uses INTEGER,
            uses_count INTEGER DEFAULT 0,
            expires_at INTEGER
        )`);
        
        // Titles table
        this.db.exec(`CREATE TABLE IF NOT EXISTS titles (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT,
            title_id TEXT
        )`);

        // Stock prices table
        this.db.exec(`CREATE TABLE IF NOT EXISTS stock_prices (
            symbol TEXT,
            price REAL,
            timestamp INTEGER
        )`);
    }

    /**
     * One place that decides whether a query can run. Every caller gets a
     * usable answer instead of an exception, which is what used to surface as
     * a hard error in the middle of a command.
     * @returns {boolean}
     */
    ready() {
        return Boolean(this.db && this.available !== false);
    }

    /**
     * @param {string} query
     * @param {...any} params
     */
    run(query, ...params) {
        if (!this.ready()) return undefined;
        try {
            return this.db.prepare(query).run(...params);
        } catch (e) {
            console.error("[db] run failed:", e?.message ?? e);
            return undefined;
        }
    }

    /**
     * @param {string} query
     * @param {...any} params
     */
    get(query, ...params) {
        if (!this.ready()) return undefined;
        try {
            return this.db.prepare(query).get(...params);
        } catch (e) {
            console.error("[db] get failed:", e?.message ?? e);
            return undefined;
        }
    }

    /**
     * @param {string} query
     * @param {...any} params
     */
    all(query, ...params) {
        if (!this.ready()) return [];
        try {
            return this.db.prepare(query).all(...params);
        } catch (e) {
            console.error("[db] all failed:", e?.message ?? e);
            return [];
        }
    }
}

export const dbCore = new DatabaseCore();
await dbCore.init();
