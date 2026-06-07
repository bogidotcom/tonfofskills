/**
 * Compute Delegation Skill
 *
 * Positions PoH miners as a decentralized inference backend that Mira (or any
 * agent) can delegate LLM tasks to.  Each miner exposes its Ollama instance
 * behind an authenticated proxy at /api/chat and /api/generate.
 *
 * Discovery flow:
 *   1. Client fetches known miner nodes from a bootnode.
 *   2. For each node, GET /status → check model + region + activeJobs.
 *   3. Pick a suitable node, POST /api/chat (or /api/generate) with Bearer key.
 *   4. Miner handles the request via its local Ollama and returns the response.
 *
 * This module provides helper functions for delegating to a specific node,
 * and for discovering available nodes from a bootnode.
 */

import * as miner from './miner-client.js';

const MINER_URL = process.env.MINER_URL || 'http://localhost:3456';
const LLM_API_KEY = process.env.LLM_API_KEY || '';

function authHeaders() {
  return LLM_API_KEY ? { Authorization: `Bearer ${LLM_API_KEY}` } : {};
}

/**
 * Delegate a chat completion to a specific miner node.
 * model defaults to the node's configured model.
 */
export async function delegateChat({ messages, model, nodeUrl = MINER_URL }) {
  const status = await miner.getStatus(nodeUrl);
  const resolvedModel = model || status.model || 'qwen2.5:1.5b';

  const res = await fetch(`${nodeUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ model: resolvedModel, messages, stream: false }),
    signal: AbortSignal.timeout(60000),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Inference failed (${res.status}): ${err}`);
  }

  return res.json();
}

/**
 * Delegate a generate (completion) request to a miner node.
 */
export async function delegateGenerate({ prompt, model, nodeUrl = MINER_URL }) {
  const status = await miner.getStatus(nodeUrl);
  const resolvedModel = model || status.model || 'qwen2.5:1.5b';

  const res = await fetch(`${nodeUrl}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ model: resolvedModel, prompt, stream: false }),
    signal: AbortSignal.timeout(60000),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Generate failed (${res.status}): ${err}`);
  }

  return res.json();
}

/**
 * List available models on a miner node.
 */
export async function listAvailableModels(nodeUrl = MINER_URL) {
  const r = await miner.listModels(nodeUrl);
  return (r.models || []).map(m => m.name || m.model || m);
}

/**
 * Discover live miner nodes from a bootnode and return those with active Ollama.
 * Returns array of { url, model, region, activeJobs }.
 */
export async function discoverInferenceNodes(bootnodeUrl) {
  const res = await fetch(`${bootnodeUrl}/peers`, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`Bootnode error: ${res.status}`);
  const { peers = [] } = await res.json();

  const results = await Promise.allSettled(
    peers.slice(0, 20).map(async peer => {
      const base = peer.apiUrl || peer.url;
      if (!base) return null;
      const status = await miner.getStatus(base);
      if (!status.model) return null;
      return { url: base, model: status.model, region: status.region, activeJobs: status.activeJobs ?? 0 };
    })
  );

  return results
    .filter(r => r.status === 'fulfilled' && r.value)
    .map(r => r.value);
}
