import 'dotenv/config';
import { startBot } from './telegram/bot.js';
import { startSkillServer } from './mira/server.js';
import { OmnistonSignal } from './signals/omniston.js';
import { IdentityHubAgent } from './identity/identity-hub.js';

const MINER_URL = process.env.MINER_URL || 'http://localhost:3456';

async function main() {
  console.log('[tonfofskills] Starting...');
  console.log(`[tonfofskills] Miner URL: ${MINER_URL}`);

  const tasks = [];

  if (process.env.TELEGRAM_BOT_TOKEN) {
    tasks.push(startBot().catch(e => console.error('[telegram] Failed:', e.message)));
  } else {
    console.warn('[telegram] TELEGRAM_BOT_TOKEN not set — bot disabled');
  }

  const skillsPort = parseInt(process.env.SKILLS_PORT || '4000');
  tasks.push(startSkillServer(skillsPort).catch(e => console.error('[skills] Failed:', e.message)));

  if (process.env.TON_WALLET) {
    const omniston = new OmnistonSignal({
      minerUrl: MINER_URL,
      tonWallet: process.env.TON_WALLET,
      toncenterKey: process.env.TONCENTER_API_KEY,
    });
    tasks.push(omniston.start().catch(e => console.error('[omniston] Failed:', e.message)));
  }

  if (process.env.IDENTITY_HUB_API_KEY && process.env.AGENT_NAME) {
    const agent = new IdentityHubAgent({
      apiKey: process.env.IDENTITY_HUB_API_KEY,
      agentName: process.env.AGENT_NAME,
      minerUrl: MINER_URL,
    });
    tasks.push(agent.init().catch(e => console.error('[identityhub] Failed:', e.message)));
  }

  await Promise.all(tasks);
}

main();
