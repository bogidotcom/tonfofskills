/**
 * Telegram Bot — natural language interface for the PoH miner.
 *
 * Commands:
 *   /start            welcome message
 *   /status           miner node status
 *   /balance          POH wallet balance
 *   /earnings         mining earnings this week
 *   /transactions     recent transactions
 *   /send             send POH  (usage: /send <to> <amount>)
 *   /verify           verify a wallet  (usage: /verify <address>)
 *   /brain            brain AI state
 *   /compute          run an LLM task on this miner  (usage: /compute <prompt>)
 *   /identity         IdentityHub reputation  (usage: /identity <username>)
 *   /help             list commands
 *
 * Natural language also accepted for the patterns below.
 */

import TelegramBot from 'node-telegram-bot-api';
import * as skills from '../skills/index.js';
import { delegateGenerate } from '../skills/compute-delegate.js';
import { IdentityHubSignal, formatSignalText } from '../identity/identity-hub.js';

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;

// Authorized Telegram user IDs (comma-separated in env). Empty = allow all.
const ALLOWED_IDS = (process.env.TELEGRAM_ALLOWED_IDS || '')
  .split(',').map(s => s.trim()).filter(Boolean).map(Number);

function isAllowed(userId) {
  return ALLOWED_IDS.length === 0 || ALLOWED_IDS.includes(userId);
}

function escapeMarkdown(text) {
  return String(text).replace(/[_*[\]()~`>#+=|{}.!-]/g, '\\$&');
}

async function safeReply(bot, chatId, text) {
  try {
    await bot.sendMessage(chatId, text, { parse_mode: 'Markdown' });
  } catch {
    await bot.sendMessage(chatId, text.replace(/[*`_]/g, ''));
  }
}

const NL_PATTERNS = [
  { re: /check.*miner.*status|miner.*status|node.*status/i, handler: () => skills.skillStatus() },
  { re: /my.*poh.*balance|balance|how much poh/i, handler: () => skills.skillBalance() },
  { re: /mining.*earnings|earnings.*week|how much.*earned/i, handler: () => skills.skillEarnings() },
  { re: /transactions|recent.*tx|transaction.*history/i, handler: () => skills.skillTransactions() },
  { re: /brain.*state|ai.*brain|brain.*status/i, handler: () => skills.skillBrainState() },
  {
    re: /send\s+([\w.]+)\s+(\d+(?:\.\d+)?)\s+poh|send\s+(\d+(?:\.\d+)?)\s+poh\s+to\s+([\w.]+)/i,
    handler: (m) => {
      const to = m[1] || m[4];
      const amount = m[2] || m[3];
      return skills.skillSend({ to, amount: parseFloat(amount) });
    },
  },
  {
    re: /verify\s+([\w.]+)|is\s+([\w.]+)\s+human|check\s+([\w.]+)/i,
    handler: (m) => skills.skillVerify(m[1] || m[2] || m[3]),
  },
  {
    re: /identity\s+([\w.]+)|reputation\s+([\w.]+)|identityhub\s+([\w.]+)/i,
    handler: async (m) => {
      const username = m[1] || m[2] || m[3];
      const signal = await new IdentityHubSignal({ minerUrl: process.env.MINER_URL }).analyze(username);
      return { text: formatSignalText(signal), data: signal };
    },
  },
];

function matchNL(text) {
  for (const { re, handler } of NL_PATTERNS) {
    const m = text.match(re);
    if (m) return () => handler(m);
  }
  return null;
}

export async function startBot() {
  if (!TOKEN) throw new Error('TELEGRAM_BOT_TOKEN is required');
  const bot = new TelegramBot(TOKEN, { polling: true });
  console.log('[telegram] Bot started (polling)');

  bot.onText(/\/start/, async (msg) => {
    if (!isAllowed(msg.from.id)) return;
    await safeReply(bot, msg.chat.id,
      `*PoH Miner Bot*\n\nControl your miner via natural language.\n\nTry:\n• "Check my miner status"\n• "What's my POH balance?"\n• "Show earnings this week"\n• /help for all commands`
    );
  });

  bot.onText(/\/help/, async (msg) => {
    if (!isAllowed(msg.from.id)) return;
    await safeReply(bot, msg.chat.id,
      `*Commands*\n/status — node status\n/balance [address] — POH balance\n/earnings [address] — 7-day mining earnings\n/transactions [address] — recent transactions\n/send <to> <amount> — send POH\n/verify <address> — PoH verdict\n/brain — AI brain state\n/compute <prompt> — run LLM on miner\n/identity <username> — IdentityHub reputation (scores, badges, socials)\n\nOr just type naturally.`
    );
  });

  bot.onText(/\/status/, async (msg) => {
    if (!isAllowed(msg.from.id)) return;
    try {
      const { text } = await skills.skillStatus();
      await safeReply(bot, msg.chat.id, text);
    } catch (e) {
      await safeReply(bot, msg.chat.id, `Error: ${e.message}`);
    }
  });

  bot.onText(/\/balance(?:\s+(\S+))?/, async (msg, match) => {
    if (!isAllowed(msg.from.id)) return;
    try {
      const { text } = await skills.skillBalance(match[1]);
      await safeReply(bot, msg.chat.id, text);
    } catch (e) {
      await safeReply(bot, msg.chat.id, `Error: ${e.message}`);
    }
  });

  bot.onText(/\/earnings(?:\s+(\S+))?/, async (msg, match) => {
    if (!isAllowed(msg.from.id)) return;
    try {
      const { text } = await skills.skillEarnings(match[1]);
      await safeReply(bot, msg.chat.id, text);
    } catch (e) {
      await safeReply(bot, msg.chat.id, `Error: ${e.message}`);
    }
  });

  bot.onText(/\/transactions(?:\s+(\S+))?/, async (msg, match) => {
    if (!isAllowed(msg.from.id)) return;
    try {
      const { text } = await skills.skillTransactions(match[1]);
      await safeReply(bot, msg.chat.id, text);
    } catch (e) {
      await safeReply(bot, msg.chat.id, `Error: ${e.message}`);
    }
  });

  bot.onText(/\/send\s+(\S+)\s+(\S+)/, async (msg, match) => {
    if (!isAllowed(msg.from.id)) return;
    try {
      const { text } = await skills.skillSend({ to: match[1], amount: parseFloat(match[2]) });
      await safeReply(bot, msg.chat.id, text);
    } catch (e) {
      await safeReply(bot, msg.chat.id, `Error: ${e.message}\nUsage: /send <address> <amount>`);
    }
  });

  bot.onText(/\/verify\s+(\S+)/, async (msg, match) => {
    if (!isAllowed(msg.from.id)) return;
    await safeReply(bot, msg.chat.id, `Verifying \`${match[1]}\`…`);
    try {
      const { text } = await skills.skillVerify(match[1]);
      await safeReply(bot, msg.chat.id, text);
    } catch (e) {
      await safeReply(bot, msg.chat.id, `Error: ${e.message}`);
    }
  });

  bot.onText(/\/brain/, async (msg) => {
    if (!isAllowed(msg.from.id)) return;
    try {
      const { text } = await skills.skillBrainState();
      await safeReply(bot, msg.chat.id, text);
    } catch (e) {
      await safeReply(bot, msg.chat.id, `Error: ${e.message}`);
    }
  });

  bot.onText(/\/compute\s+(.+)/s, async (msg, match) => {
    if (!isAllowed(msg.from.id)) return;
    const prompt = match[1].trim();
    await safeReply(bot, msg.chat.id, `Running on miner…`);
    try {
      const r = await delegateGenerate({ prompt });
      const reply = r.response || r.message?.content || JSON.stringify(r).slice(0, 500);
      await safeReply(bot, msg.chat.id, `*Miner says:*\n${reply}`);
    } catch (e) {
      await safeReply(bot, msg.chat.id, `Inference error: ${e.message}`);
    }
  });

  bot.onText(/\/identity\s+(\S+)/, async (msg, match) => {
    if (!isAllowed(msg.from.id)) return;
    const username = match[1].trim();
    await safeReply(bot, msg.chat.id, `Looking up \`${username}\` on IdentityHub…`);
    try {
      const signal = await new IdentityHubSignal({ minerUrl: process.env.MINER_URL }).analyzeAndPush(username);
      await safeReply(bot, msg.chat.id, formatSignalText(signal));
    } catch (e) {
      await safeReply(bot, msg.chat.id, `Error: ${e.message}`);
    }
  });

  // Natural language fallback (non-command messages)
  bot.on('message', async (msg) => {
    if (!isAllowed(msg.from.id)) return;
    if (!msg.text || msg.text.startsWith('/')) return;
    const handler = matchNL(msg.text);
    if (!handler) return;
    try {
      const { text } = await handler();
      await safeReply(bot, msg.chat.id, text);
    } catch (e) {
      await safeReply(bot, msg.chat.id, `Error: ${e.message}`);
    }
  });

  bot.on('polling_error', (err) => console.error('[telegram]', err.message));
  return bot;
}
