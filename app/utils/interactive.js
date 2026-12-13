/**
 * Copyright (C) 2025-2026 Ryuhan
 *
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/
 *
 * This code is part of Rimuru MD project
 */

/**
 * Helpers for advanced Interactive Messages (Polls, Shop, Spoilers)
 * Using simplified formats for @itsliaaa/baileys
 */

export const InteractiveHelper = {
  /**
   * Send a Poll
   * @param {string} name 
   * @param {string[]} values 
   * @param {string} correctAnswer 
   * @returns {import('baileys').AnyMessageContent}
   */
  toPoll: (name, values, correctAnswer) => ({
    poll: {
      name,
      values,
      correctAnswer,
      selectableOptionsCount: 1,
    }
  }),

  /**
   * Send a Shop/Product Message
   * @param {string} businessOwnerJid 
   * @param {string} productId 
   * @param {string} title 
   * @returns {import('baileys').AnyMessageContent}
   */
  toShop: (businessOwnerJid, productId, title) => ({
    product: {
      product: {
        productId,
        title,
        currencyCode: "IDR",
        priceAmount1000: 1000000,
      },
      businessOwnerJid
    }
  }),

  /**
   * Helper for Image Spoiler
   * @param {import('baileys').AnyMessageContent} messageContent 
   * @returns {import('baileys').AnyMessageContent}
   */
  toSpoiler: (messageContent) => ({
    ...messageContent,
    viewOnce: true
  })
};
