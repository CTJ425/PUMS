#!/usr/bin/env node
/**
 * Registers PUMS Discord Slash Commands (/spotlight, /price, /ask).
 *
 * Usage:
 *   # Guild-scoped (instant update for DEV server testing):
 *   DISCORD_APP_ID=... DISCORD_BOT_TOKEN=... DISCORD_GUILD_ID=... node scripts/register-discord-commands.mjs
 *
 *   # Global (takes up to 1 hour to propagate):
 *   DISCORD_APP_ID=... DISCORD_BOT_TOKEN=... node scripts/register-discord-commands.mjs
 */

const appId = process.env.DISCORD_APP_ID?.trim();
const botToken = process.env.DISCORD_BOT_TOKEN?.trim();
const guildId = process.env.DISCORD_GUILD_ID?.trim();

if (!appId || !botToken) {
  console.error("Missing required env vars: DISCORD_APP_ID and DISCORD_BOT_TOKEN");
  process.exit(1);
}

const COMMANDS = [
  {
    name: "spotlight",
    description: "開啟各職業重點裝備最低價 TOP 10 互動選單（支援武器/防飾品切換與翻頁）",
    options: [
      {
        name: "job",
        description: "職業（預設劍士）",
        type: 3,
        required: false,
        choices: [
          { name: "劍士", value: "warrior" },
          { name: "弓箭手", value: "archer" },
          { name: "盜賊", value: "thief" },
          { name: "法師", value: "magician" },
          { name: "海盜", value: "pirate" },
        ],
      },
      {
        name: "slot",
        description: "部位（預設武器）",
        type: 3,
        required: false,
        choices: [
          { name: "武器", value: "weapon" },
          { name: "防具／飾品", value: "armour_accessory" },
        ],
      },
      {
        name: "threshold",
        description: "門檻數值（武器為攻擊力，防飾品為主屬 %）",
        type: 4,
        required: false,
        min_value: 1,
        max_value: 150,
      },
      {
        name: "max_price",
        description: "最高單價上限（楓幣，選填）",
        type: 4,
        required: false,
        min_value: 1,
      },
    ],
  },
  {
    name: "price",
    description: "雙語搜尋交易所道具目前最低價與近 30 日均價",
    options: [
      {
        name: "query",
        description: "道具名稱關鍵字（繁中 / 簡中 / 英文 / 韓文）",
        type: 3,
        required: true,
      },
    ],
  },
  {
    name: "ask",
    description: "用自然語言快速查裝備排行榜或道具價格（免 LLM 規則解析）",
    options: [
      {
        name: "query",
        description: "例：法師武器 15以上 5億以下、弓箭手防具 20%、混沌卷軸 價格",
        type: 3,
        required: true,
      },
    ],
  },
];

const endpoint = guildId
  ? `https://discord.com/api/v10/applications/${encodeURIComponent(appId)}/guilds/${encodeURIComponent(guildId)}/commands`
  : `https://discord.com/api/v10/applications/${encodeURIComponent(appId)}/commands`;

const res = await fetch(endpoint, {
  method: "PUT",
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bot ${botToken}`,
  },
  body: JSON.stringify(COMMANDS),
});

const text = await res.text();
if (!res.ok) {
  console.error(`Discord API error (${res.status}): ${text}`);
  process.exit(1);
}

const registered = JSON.parse(text);
console.log(
  `Registered ${registered.length} command(s) (${guildId ? `guild=${guildId}` : "global"}):`,
  registered.map((c) => `/${c.name}`).join(", "),
);
