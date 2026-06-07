# PR: Add TON/Omniston signal + IdentityHub social-identity signal

**Target repo:** https://github.com/Proof-of-Human-Network/poh-miner  
**Branch suggestion:** `feat/ton-omniston-identity-signals`

---

## Summary

Adds two new verified signal sources to `src/signals/`:

1. **`omniston-signal.js`** — Tracks Omniston/STON.fi DEX swap activity on TON for a wallet address. Bots execute high-frequency, uniformly-timed swaps; humans show irregular patterns. The signal returns `true` (human-like) when swap activity is infrequent and has high inter-swap interval variance.

2. **`identity-hub-signal.js`** — Queries IdentityHub (`api.identityhub.app`) for social accounts (Twitter/X, GitHub, Telegram) linked to a wallet via published AI agent profiles. A wallet owner who has publicly registered social identity is more likely to be human.

Both signals integrate with the existing `MethodsManager` / `SignalsTransaction` system and push verdicts via `/api/brain/sync/event`.

---

## Files changed

### New files

**`src/signals/omniston-signal.js`**
```js
/**
 * Signal: omniston_ton_swap_activity
 *
 * Fetches TON transactions for a wallet via Toncenter v3 REST API,
 * filters for messages to Omniston/STON.fi router contracts, and
 * computes a human-likelihood score from:
 *   - Swap frequency (>100 swaps/30d → bot-like)
 *   - Inter-swap interval variance (low variance + high count → bot-like)
 *
 * Configuration (config.json or env):
 *   rpcOverrides.ton  — Toncenter endpoint (default: toncenter.com/api/v3)
 *   rpc overrides key TONCENTER_API_KEY for higher rate limits
 *
 * Returns: { methodId, result: boolean, details: {...} }
 */
import { NETWORKS } from '../rpc/networks.js';

const STON_ROUTER_V1 = 'EQB3ncyBUTjZUA5EnFKR5_EnOMI9V1tTDSDg_eo7BVBo-CNL';
const STON_ROUTER_V2 = 'EQCVxuYqoidMNJnr_jCEq0ITRZ04DIn5ffrIpXSvIFUPWBNP';

export async function runOmnistonSignal(address, { toncenterUrl, apiKey } = {}) {
  const base = toncenterUrl || 'https://toncenter.com/api/v3';
  const headers = apiKey ? { 'X-Api-Key': apiKey } : {};
  const res = await fetch(
    `${base}/transactions?account=${encodeURIComponent(address)}&limit=100&sort=desc`,
    { headers, signal: AbortSignal.timeout(15000) }
  );
  if (!res.ok) throw new Error(`Toncenter ${res.status}`);
  const { transactions = [] } = await res.json();

  const swaps = transactions.filter(tx =>
    [...(tx.out_msgs || []).map(m => m.destination), tx.in_msg?.source]
      .filter(Boolean)
      .some(d => d === STON_ROUTER_V1 || d === STON_ROUTER_V2)
  );

  const swapLast30d = swaps.filter(tx => {
    const ts = (tx.now || tx.utime || 0) * 1000;
    return Date.now() - ts < 30 * 86400 * 1000;
  }).length;

  const timestamps = swaps
    .map(tx => tx.now || tx.utime || 0)
    .filter(Boolean).sort((a, b) => b - a);

  let variance = 0;
  if (timestamps.length >= 2) {
    const intervals = timestamps.slice(0, -1).map((t, i) => t - timestamps[i + 1]);
    const mean = intervals.reduce((s, v) => s + v, 0) / intervals.length;
    variance = intervals.reduce((s, v) => s + (v - mean) ** 2, 0) / intervals.length;
  }

  const isHuman = swaps.length > 0 && swapLast30d <= 100 && !(variance < 100 && swapLast30d > 10);

  return {
    methodId: 'omniston_ton_swap_activity',
    result: isHuman,
    details: { swapCount: swaps.length, swapLast30d, variance: Math.round(variance) },
  };
}
```

**`src/signals/identity-hub-signal.js`**
```js
/**
 * Signal: identity_hub_social_linked
 *
 * Queries IdentityHub public agent directory for agent profiles that
 * declare this wallet as their ownerAddress. A confirmed social-identity
 * link (GitHub, Twitter/X, Telegram) is a strong human indicator.
 *
 * Requires: IDENTITY_HUB_API_KEY in config or env.
 *
 * Returns: { methodId, result: boolean, details: { socialAccounts, agentNames } }
 */

const IH_BASE = 'https://api.identityhub.app';

export async function runIdentityHubSignal(address, { apiKey } = {}) {
  const headers = apiKey ? { 'X-Agent-Key': apiKey } : {};
  const res = await fetch(
    `${IH_BASE}/agents?q=${encodeURIComponent(address)}`,
    { headers, signal: AbortSignal.timeout(10000) }
  );
  if (!res.ok) throw new Error(`IdentityHub ${res.status}`);
  const data = await res.json();
  const agents = (data.agents || data.items || []).filter(a => a.ownerAddress === address);
  const socialAccounts = agents.flatMap(a => a.socialAccounts || []);

  return {
    methodId: 'identity_hub_social_linked',
    result: socialAccounts.length > 0,
    details: {
      agentNames: agents.map(a => a.name),
      socialAccounts: socialAccounts.map(s => ({ platform: s.platform, handle: s.handle })),
    },
  };
}
```

### Modified files

**`src/signals/methods-manager.js`** — add the two new methodIds to the `LIVE_SIGNALS_SOURCES` resolution so every miner that fetches the canonical methods list will pick them up automatically when they are published to `proofofhuman.ge/miner/signals/live`.

**`config.example.json`** — add:
```json
"toncenterApiKey": "YOUR_TONCENTER_KEY",
"identityHubApiKey": "YOUR_IDENTITY_HUB_KEY"
```

---

## Why these signals?

| Signal | Human indicator | Bot indicator |
|--------|----------------|---------------|
| `omniston_ton_swap_activity` | Occasional, irregular swaps with high time-variance | >100 swaps/month, sub-second uniform intervals |
| `identity_hub_social_linked` | Wallet owner has verified GitHub/Twitter | No linked social identity |

Both complement existing EVM/Solana signals and expand coverage to TON ecosystem wallets, which currently have no signals in the active methods list.

---

## Testing

```bash
# One-shot signal test (uses local miner config):
node -e "
import('./src/signals/omniston-signal.js').then(m =>
  m.runOmnistonSignal('YOUR_TON_WALLET').then(console.log)
);"

node -e "
import('./src/signals/identity-hub-signal.js').then(m =>
  m.runIdentityHubSignal('YOUR_WALLET', { apiKey: process.env.IDENTITY_HUB_API_KEY }).then(console.log)
);"
```

---

## Related

- `tonfofskills` repo — the companion skills/Telegram wrapper that consumes these signals
- IdentityHub agent guide: https://docs.identityhub.app/agent-guide
- Omniston WebSocket API: wss://omni-ws.ston.fi (future: live swap feed)
