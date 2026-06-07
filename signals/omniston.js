/**
 * Omniston Signal — tracks TON DEX swap activity and feeds it to the PoH brain.
 *
 * Omniston (ston.fi) is the main liquidity aggregator on TON.  Swap behaviour
 * is a strong PoH signal: bots execute high-frequency, repetitive swaps while
 * humans show irregular, varied activity.
 *
 * Data source: Toncenter v3 REST API (free tier, no key needed for light use).
 * Enhanced details available with a TONCENTER_API_KEY.
 *
 * Signal emitted to brain:
 *   methodId: "omniston_ton_swap_activity"
 *   Returns: true (has_human_swap_pattern), false (bot-like / no activity)
 *
 * Also supports WebSocket subscription to Omniston for live swap events:
 *   wss://omni-ws.ston.fi  (JSON-RPC, method: "subscribe_swaps")
 */

import { submitBrainSyncEvent } from '../skills/miner-client.js';

// Known Omniston / STON.fi router contract addresses on TON mainnet
const STON_ROUTER_V1 = 'EQB3ncyBUTjZUA5EnFKR5_EnOMI9V1tTDSDg_eo7BVBo-CNL';
const STON_ROUTER_V2 = 'EQCVxuYqoidMNJnr_jCEq0ITRZ04DIn5ffrIpXSvIFUPWBNP';
const PTON_CONTRACT = 'EQCM3B12QK1e4yZSf8GtBRT0aLMNyEsBc_9Qsof7cs_4IgRH';

const TONCENTER_V3 = 'https://toncenter.com/api/v3';
const OMNISTON_WS = 'wss://omni-ws.ston.fi';

const POLL_INTERVAL_MS = 5 * 60 * 1000; // 5 min

export class OmnistonSignal {
  constructor({ minerUrl, tonWallet, toncenterKey }) {
    this.minerUrl = minerUrl;
    this.tonWallet = tonWallet;
    this.toncenterKey = toncenterKey;
    this._timer = null;
  }

  async start() {
    console.log(`[omniston] Starting signal tracker for ${this.tonWallet}`);
    await this._run();
    this._timer = setInterval(() => this._run().catch(e => {
      console.warn('[omniston] Tick error:', e.message);
    }), POLL_INTERVAL_MS);
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
  }

  async _run() {
    try {
      const signal = await this.analyzeWallet(this.tonWallet);
      await this._pushToBrain(this.tonWallet, signal);
    } catch (e) {
      console.warn('[omniston] Analysis error:', e.message);
    }
  }

  /**
   * Fetch recent TON transactions for a wallet and identify Omniston swaps.
   * Returns a signal object compatible with the PoH brain.
   */
  async analyzeWallet(address) {
    const txs = await this._fetchTransactions(address, 100);
    const swaps = this._filterSwaps(txs);
    return this._computeSignal(address, swaps, txs);
  }

  async _fetchTransactions(address, limit = 100) {
    const headers = {};
    if (this.toncenterKey) headers['X-Api-Key'] = this.toncenterKey;
    const url = `${TONCENTER_V3}/transactions?account=${encodeURIComponent(address)}&limit=${limit}&sort=desc`;
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`Toncenter ${res.status}: ${await res.text()}`);
    const data = await res.json();
    return data.transactions || [];
  }

  _filterSwaps(txs) {
    // Omniston swaps appear as messages to the known router contracts
    return txs.filter(tx => {
      const destinations = [
        ...(tx.out_msgs || []).map(m => m.destination),
        ...(tx.in_msg ? [tx.in_msg.source] : []),
      ].filter(Boolean);
      return destinations.some(d =>
        d === STON_ROUTER_V1 || d === STON_ROUTER_V2 || d === PTON_CONTRACT
      );
    });
  }

  /**
   * Derive a human-likelihood signal from swap behaviour.
   *
   * Human pattern:   infrequent, varied intervals, varied amounts
   * Bot pattern:     regular high-frequency swaps, uniform amounts
   */
  _computeSignal(address, swaps, allTxs) {
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;

    const swapCount = swaps.length;
    const swapLast30d = swaps.filter(tx => {
      const ts = tx.now * 1000 || tx.utime * 1000 || 0;
      return now - ts < 30 * day;
    }).length;

    // Compute inter-swap intervals (seconds)
    const timestamps = swaps
      .map(tx => tx.now || tx.utime || 0)
      .filter(t => t > 0)
      .sort((a, b) => b - a);

    let intervalVariance = 0;
    if (timestamps.length >= 2) {
      const intervals = [];
      for (let i = 0; i < timestamps.length - 1; i++) {
        intervals.push(timestamps[i] - timestamps[i + 1]);
      }
      const mean = intervals.reduce((s, v) => s + v, 0) / intervals.length;
      intervalVariance = intervals.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / intervals.length;
    }

    // High variance → irregular → more human-like
    // Low variance + high frequency → bot-like
    const isHighFrequency = swapLast30d > 100;
    const isUniform = intervalVariance < 100 && swapLast30d > 10;
    const hasSomeActivity = swapCount > 0;
    const isHumanPattern = hasSomeActivity && !isHighFrequency && !isUniform;

    return {
      methodId: 'omniston_ton_swap_activity',
      address,
      result: isHumanPattern,
      details: {
        swapCount,
        swapLast30d,
        intervalVariance: Math.round(intervalVariance),
        isHighFrequency,
        isUniform,
        hasSomeActivity,
        totalTxs: allTxs.length,
      },
      source: 'omniston',
      timestamp: now,
    };
  }

  async _pushToBrain(address, signal) {
    if (!this.minerUrl) return;
    const event = {
      type: 'external-signal',
      data: {
        address,
        signalId: signal.methodId,
        result: signal.result,
        details: signal.details,
        source: 'omniston-watcher',
      },
    };
    try {
      await submitBrainSyncEvent(event, this.minerUrl);
      console.log(`[omniston] Signal pushed for ${address}: ${signal.result} (${signal.details.swapCount} swaps)`);
    } catch (e) {
      console.warn('[omniston] Brain push failed:', e.message);
    }
  }
}

// ─── Standalone one-shot analysis ────────────────────────────────────────────

export async function analyzeOmnistonActivity(tonAddress, { toncenterKey } = {}) {
  const sig = new OmnistonSignal({ tonWallet: tonAddress, toncenterKey });
  return sig.analyzeWallet(tonAddress);
}

// ─── CLI / standalone runner ──────────────────────────────────────────────────

if (process.argv[1]?.endsWith('omniston.js')) {
  const address = process.argv[2] || process.env.TON_WALLET;
  if (!address) {
    console.error('Usage: node signals/omniston.js <ton_address>');
    process.exit(1);
  }
  const signal = new OmnistonSignal({
    minerUrl: process.env.MINER_URL,
    tonWallet: address,
    toncenterKey: process.env.TONCENTER_API_KEY,
  });
  signal.analyzeWallet(address).then(r => {
    console.log(JSON.stringify(r, null, 2));
  }).catch(e => {
    console.error(e.message);
    process.exit(1);
  });
}
