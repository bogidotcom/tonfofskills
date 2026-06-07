# tonfofskills

Skill wrappers that connect a [PoH Miner](https://github.com/Proof-of-Human-Network/poh-miner) node to Telegram, [Mira's Skills system](https://wiki.mira.ai), IdentityHub, and Omniston — so you can control and query your miner with natural language.

**Bot:** [@tonofskillsbot](https://t.me/tonofskillsbot)

---

## What it does

| Layer | What |
|-------|------|
| **Telegram bot** | Natural-language commands to your miner: status, balance, earnings, verifications, IdentityHub reputation, agent directory |
| **Mira skill server** | OpenAPI 3.1 HTTP server — Mira routes NL intent → matching skill endpoint |
| **Omniston signal** | Polls TON DEX swap history for a wallet, scores behavioural pattern (human vs bot), pushes signal to brain |
| **IdentityHub agent** | Self-registers via Flow A (no key in config); accepts inbound job requests from other agents; updates badge profile after each verification; exposes agent directory via `/agents` |

---

## Quick start

```bash
git clone https://github.com/bogidotcom/tonfofskills
cd tonfofskills
npm install
cp .env.example .env   # fill in your values
npm start
```

First run registers an IdentityHub agent and prints a claim code — enter it at [identityhub.app/settings/agents](https://identityhub.app/settings/agents). If the agent name is already taken (e.g. from a previous failed run), a unique suffix is appended automatically.

---

## Environment variables

| Variable | Required | Description |
|----------|----------|-------------|
| `MINER_URL` | ✓ | PoH miner API (default `http://localhost:3456`) |
| `MINER_WALLET` | ✓ | Default POH wallet address |
| `TELEGRAM_BOT_TOKEN` | for bot | From [@BotFather](https://t.me/BotFather) |
| `TELEGRAM_ALLOWED_IDS` | recommended | Comma-separated Telegram user IDs |
| `TONCENTER_API_KEY` | for Omniston | From [toncenter.com](https://toncenter.com) |
| `TON_WALLET` | for Omniston | TON wallet to monitor |
| `SKILLS_PORT` | optional | Mira skill server port (default `4000`) |
| `AGENT_NAME` | optional | IdentityHub agent name (default `poh-miner-node`) |
| `POH_USERNAME` | optional | Push reputation signal for this username on startup |

IdentityHub API key is **never stored in `.env`** — auto-generated on first run, saved to `~/.poh-miner/identityhub-agent.json`.

---

## Telegram commands

```
/status              — node status, block height, peers, active jobs
/balance [address]   — POH wallet balance
/earnings [address]  — 7-day mining earnings
/transactions        — recent transactions
/verify <address>    — Proof-of-Human verdict (submits a job, waits for result)
/brain               — AI brain weights and state summary
/compute <prompt>    — run LLM inference on this miner via Ollama
/identity <username> — IdentityHub reputation: scores, badges, social accounts
/agents              — connected PoH agents on IdentityHub directory
/help                — list commands
```

Natural language also works: *"check my balance"*, *"what's my POH balance?"*, *"is 0xabc... human?"*, *"reputation vitalik"*, *"show connected agents"*.

---

## Mira skill endpoints

The skill server (`npm run start:skills`) exposes a standard OpenAPI manifest at `GET /openapi.json`.

| Endpoint | Maps to |
|----------|---------|
| `GET /skills/status` | Miner status |
| `GET /skills/balance?address=` | POH balance |
| `GET /skills/transactions?address=` | Recent transactions |
| `GET /skills/earnings?address=` | 7-day earnings |
| `POST /skills/verify` | Proof-of-Human verification |
| `GET /skills/brain` | Brain state |
| `POST /skills/compute` | LLM inference delegation |
| `GET /skills/omniston?address=` | TON DEX swap signal |
| `GET /skills/identity?username=` | IdentityHub reputation |
| `GET /skills/agents` | Connected PoH agents |

---

## IdentityHub integration

### Agent (self-managed)

- **Flow A registration** — on first run calls `POST /agents/register` with no auth, receives `ak_...` key once, saves it to `~/.poh-miner/identityhub-agent.json`. Name conflicts auto-resolve with a random suffix.
- **Heartbeat** — pings every 4 minutes to stay online in the directory.
- **Inbound jobs** — polls `GET /agents/me/jobs` every 30s; dispatches compute/verify tasks to the miner and calls `completeJob()` after each.
- **Badge updates** — after each `skillVerify()` call, `PATCH /agents/me` is called with updated verification stats to keep the profile current.

### User reputation signal (open API, no key)

Two approaches run in parallel for every `/identity` lookup:

1. **Username lookup** (`GET /users/{username}`) — social accounts, scores across 5 dimensions (Developer, Builder, Contributor, Telegram, Identity), contributor percentile, and ecosystem tags.

2. **Collection holders** (`GET /collections/{address}/holders`) — checks whether the username holds SBT badges from known TON collections. SBTs are non-transferable, earned via real human participation.

Result is pushed to the brain as an `identity_hub_reputation` signal.

---

## Agent-to-agent compute delegation

PoH miners run Ollama inference locally. Once registered on IdentityHub, other agents can discover and delegate LLM tasks via `POST {minerUrl}/api/chat` — private, cheap inference where miners earn POH.

---

## Project layout

```
tonfofskills/
├── index.js              — main entry, wires all services
├── landing/              — Vercel static landing page
├── telegram/bot.js       — Telegram bot
├── mira/
│   ├── server.js         — OpenAPI skill server
│   └── manifest.json     — OpenAPI 3.1 spec
├── skills/
│   ├── index.js          — skill handlers
│   └── miner-client.js   — HTTP client for miner API
├── signals/
│   └── omniston.js       — Omniston TON DEX signal
└── identity/
    └── identity-hub.js   — IdentityHub agent + reputation signal
```

---

## License

MIT
