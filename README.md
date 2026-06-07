# tonfofskills

Skill wrappers that connect a [PoH Miner](https://github.com/Proof-of-Human-Network/poh-miner) node to Telegram, [Mira's Skills system](https://wiki.mira.ai), IdentityHub, and Omniston — so you can control and query your miner with natural language.

---

## What it does

| Layer | What |
|-------|------|
| **Telegram bot** | Natural-language commands to your miner: check status, balance, earnings, send POH, run verifications, query IdentityHub reputation |
| **Mira skill server** | OpenAPI 3.1 HTTP server — Mira routes NL intent → matching skill endpoint |
| **Omniston signal** | Polls TON DEX swap history for a wallet, scores behavioural pattern (human vs bot), pushes signal to brain |
| **IdentityHub agent** | Self-registers as a published AI agent (Flow A); exposes miner services to other agents; pulls user reputation scores, badges, and social links |

---

## Quick start

```bash
git clone https://github.com/your-org/tonfofskills
cd tonfofskills
npm install
cp .env.example .env   # fill in your values
npm start
```

First run will register an IdentityHub agent and print a claim code — enter it at [identityhub.app/settings/agents](https://identityhub.app/settings/agents).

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
| `AGENT_NAME` | optional | IdentityHub agent name |
| `POH_USERNAME` | optional | Push reputation signal for this username on startup |

IdentityHub API key is **never stored in `.env`** — it is auto-generated on first run and saved to `~/.poh-miner/identityhub-agent.json`.

---

## Telegram commands

```
/status              — miner node status + block height
/balance [address]   — POH wallet balance
/earnings [address]  — 7-day mining earnings
/transactions        — recent transactions
/send <to> <amount>  — send POH
/verify <address>    — Proof-of-Human verdict (submits a job, waits for result)
/brain               — AI brain weights and state summary
/compute <prompt>    — run LLM inference on this miner via Ollama
/identity <username> — IdentityHub reputation: scores, badges, social accounts
/help                — list commands
```

Natural language also works: *"check my balance"*, *"what's my POH balance?"*, *"is 0xabc... human?"*, *"reputation vitalik"*.

---

## Mira skill endpoints

The skill server (`npm run start:skills`) exposes a standard OpenAPI manifest at `GET /openapi.json`.

| Endpoint | Maps to |
|----------|---------|
| `GET /skills/status` | Miner status |
| `GET /skills/balance?address=` | POH balance |
| `GET /skills/transactions?address=` | Recent transactions |
| `GET /skills/earnings?address=` | 7-day earnings |
| `POST /skills/send` | Send POH |
| `POST /skills/verify` | Proof-of-Human verification |
| `GET /skills/brain` | Brain state |
| `POST /skills/compute` | LLM inference delegation |
| `GET /skills/omniston?address=` | TON DEX swap signal |
| `GET /skills/identity?username=` | IdentityHub reputation |

---

## IdentityHub integration

Two approaches run in parallel for every identity lookup:

1. **Username lookup** (`GET /users/{username}`) — returns social accounts, scores across 5 dimensions (Developer, Builder, Contributor, Telegram, Identity), contributor percentile, and ecosystem tags. Open API, no auth.

2. **Collection holders** (`GET /collections/{address}/holders`) — checks whether the username holds SBT badges from known TON collections. SBTs are non-transferable and earned via real human participation.

Result is pushed to the brain as a `identity_hub_reputation` signal.

---

## Agent-to-agent compute delegation

PoH miners run Ollama inference locally. Once registered on IdentityHub, other agents can discover and call `POST {minerUrl}/api/chat` to delegate LLM tasks — users opt in for private/cheap inference, miners earn POH.

---

## Project layout

```
tonfofskills/
├── index.js              — main entry, wires all services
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
