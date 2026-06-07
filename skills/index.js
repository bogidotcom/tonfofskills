/**
 * Skill handlers — each returns { text, data } for easy use by both
 * Telegram bot and Mira HTTP server.
 */

import * as miner from './miner-client.js';
import { updateAgentStats, listConnectedAgents } from '../identity/identity-hub.js';

const MINER_URL = process.env.MINER_URL || 'http://localhost:3456';

// ─── Status ──────────────────────────────────────────────────────────────────

export async function skillStatus() {
  const s = await miner.getStatus(MINER_URL);
  if (s.error) throw new Error(s.error);
  const blockHeight = s.blockHeight ?? s.block ?? s.currentBlock ?? s.chainHeight ?? null;
  const lines = [
    `*PoH Miner Status*`,
    `Wallet: \`${s.wallet || 'unknown'}\``,
    `Region: ${s.region || 'auto'}`,
    blockHeight != null ? `Block height: ${blockHeight}` : null,
    `Peers: ${s.peers ?? s.peerCount ?? '?'}`,
    `Active jobs: ${s.activeJobs ?? '?'}`,
    `Model: ${s.model || '?'}`,
    `Signals hash: \`${s.methodsHash || '?'}\``,
    `Methods: ${s.methodsCount ?? '?'}`,
  ].filter(Boolean);
  return { text: lines.join('\n'), data: s };
}

// ─── Balance ─────────────────────────────────────────────────────────────────

export async function skillBalance(address) {
  address = address || process.env.MINER_WALLET;
  if (!address) throw new Error('No wallet address provided. Set MINER_WALLET or pass an address.');
  const r = await miner.getBalance(address, MINER_URL);
  if (r.error) throw new Error(r.error);
  const bal = typeof r.balance === 'number' ? (r.balance / 1e9).toFixed(6) : r.balance;
  return {
    text: `*POH Balance*\nAddress: \`${r.address}\`\nBalance: *${bal} POH*`,
    data: r,
  };
}

// ─── Transactions ─────────────────────────────────────────────────────────────

export async function skillTransactions(address, limit = 10) {
  address = address || process.env.MINER_WALLET;
  if (!address) throw new Error('No wallet address provided.');
  const r = await miner.getTransactions(address, MINER_URL);
  if (r.error) throw new Error(r.error);
  const txs = (r.transactions || []).slice(-limit);
  if (!txs.length) return { text: 'No transactions found.', data: r };
  const lines = [`*Recent Transactions* (${txs.length})`];
  for (const tx of txs.reverse()) {
    const ts = tx.timestamp ? new Date(tx.timestamp).toISOString().slice(0, 16) : '?';
    const type = tx.type || 'mining';
    const amt = typeof tx.amount === 'number' ? (tx.amount / 1e9).toFixed(4) : String(tx.amount ?? '?');
    lines.push(`• [${ts}] ${type}: ${amt} POH`);
  }
  return { text: lines.join('\n'), data: r };
}

// ─── Verify wallet ───────────────────────────────────────────────────────────

export async function skillVerify(address) {
  if (!address) throw new Error('Wallet address required.');
  const job = await miner.submitVerifyJob(address, MINER_URL);
  if (job.error) throw new Error(job.error);
  const result = await miner.waitForJobResult(job.jobId, MINER_URL, { timeoutMs: 90000 });
  const verdict = result.verdict || 'unknown';
  const conf = result.confidence != null ? `${(result.confidence * 100).toFixed(1)}%` : '?';

  // Update IdentityHub agent profile with latest verification stats (non-blocking)
  updateAgentStats({
    verificationsTotal: result.totalVerifications,
    lastVerifiedAt: Date.now(),
    minerUrl: MINER_URL,
  }).catch(() => {});

  const lines = [
    `*Wallet Verification*`,
    `Address: \`${address}\``,
    `Verdict: *${verdict}*`,
    `Confidence: ${conf}`,
    result.reasoning ? `Reasoning: ${result.reasoning.slice(0, 200)}` : '',
  ].filter(Boolean);
  return { text: lines.join('\n'), data: result };
}

// ─── Connected agents ─────────────────────────────────────────────────────────

export async function skillConnectedAgents() {
  const agents = await listConnectedAgents({ limit: 8 });
  if (!agents.length) return { text: 'No connected PoH agents found on IdentityHub.', data: [] };
  const lines = [`*Connected PoH Agents* (${agents.length})`];
  for (const a of agents) {
    const status = a.status === 'online' ? '🟢' : '⚪';
    lines.push(`${status} *${a.displayName || a.name}*`);
    if (a.bio) lines.push(`   ${a.bio.slice(0, 80)}`);
  }
  return { text: lines.join('\n'), data: agents };
}

// ─── Brain state ──────────────────────────────────────────────────────────────

export async function skillBrainState() {
  const r = await miner.getBrainState(MINER_URL);
  if (r.error) throw new Error(r.error);
  const summary = (r.stateSummary || '')
    .replace(/genesis knowledge base[^\n]*/gi, '')
    .replace(/\n{2,}/g, '\n')
    .trim()
    .slice(0, 300);
  const lines = [
    `*Brain State*`,
    `Weights: ${r.weightsCount ?? '?'} signals`,
    `Feedback entries: ${r.feedbackCount ?? '?'}`,
    `Model: ${r.model || '?'}`,
    summary ? `Summary: ${summary}` : null,
  ].filter(Boolean);
  return { text: lines.join('\n'), data: r };
}

// ─── Earnings (week) ─────────────────────────────────────────────────────────

export async function skillEarnings(address) {
  address = address || process.env.MINER_WALLET;
  if (!address) throw new Error('No wallet address provided.');
  const r = await miner.getTransactions(address, MINER_URL);
  if (r.error) throw new Error(r.error);
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const weekTxs = (r.transactions || []).filter(tx =>
    tx.timestamp > weekAgo && (tx.type === 'mining' || tx.type === 'reward')
  );
  const total = weekTxs.reduce((sum, tx) => sum + (tx.amount || 0), 0);
  return {
    text: `*Mining Earnings (7 days)*\nAddress: \`${address}\`\nTotal: *${(total / 1e9).toFixed(6)} POH*\nJobs: ${weekTxs.length}`,
    data: { address, total, count: weekTxs.length, transactions: weekTxs },
  };
}
