/**
 * Mira Skill Server
 *
 * Exposes the PoH miner skill set as a standard HTTP API compatible with
 * Mira's skills system (OpenAPI 3.1 manifest at GET /openapi.json).
 *
 * Mira routes natural-language intent → matching operationId → HTTP call.
 * The server parses params/body and delegates to the skills layer.
 */

import http from 'http';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import * as skills from '../skills/index.js';
import { delegateGenerate } from '../skills/compute-delegate.js';
import { analyzeOmnistonActivity } from '../signals/omniston.js';
import { IdentityHubAgent } from '../identity/identity-hub.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(readFileSync(join(__dirname, 'manifest.json'), 'utf8'));

const ihAgent = process.env.IDENTITY_HUB_API_KEY
  ? new IdentityHubAgent({
      apiKey: process.env.IDENTITY_HUB_API_KEY,
      agentName: process.env.AGENT_NAME || 'poh-miner-agent',
      minerUrl: process.env.MINER_URL,
    })
  : null;

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function json(res, data, status = 200) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(data));
}

function error(res, msg, status = 400) {
  json(res, { error: msg }, status);
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', c => raw += c);
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); }
      catch (e) { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

async function handleRequest(req, res, urlObj, body) {
  const path = urlObj.pathname;
  const q = urlObj.searchParams;

  // ── Manifest / discovery ────────────────────────────────────────────────
  if (path === '/openapi.json' || path === '/manifest.json') {
    // Rewrite server URL to current host
    const host = req.headers.host || `localhost:${process.env.SKILLS_PORT || 4000}`;
    const m = { ...manifest, servers: [{ url: `http://${host}`, description: 'This instance' }] };
    return json(res, m);
  }

  if (path === '/' || path === '/health') {
    return json(res, { status: 'ok', skills: Object.keys(manifest.paths) });
  }

  // ── Skill endpoints ─────────────────────────────────────────────────────
  if (path === '/skills/status' && req.method === 'GET') {
    const r = await skills.skillStatus();
    return json(res, r);
  }

  if (path === '/skills/balance' && req.method === 'GET') {
    const r = await skills.skillBalance(q.get('address'));
    return json(res, r);
  }

  if (path === '/skills/transactions' && req.method === 'GET') {
    const r = await skills.skillTransactions(q.get('address'), parseInt(q.get('limit') || '10'));
    return json(res, r);
  }

  if (path === '/skills/earnings' && req.method === 'GET') {
    const r = await skills.skillEarnings(q.get('address'));
    return json(res, r);
  }

  if (path === '/skills/send' && req.method === 'POST') {
    const { from, to, amount } = body;
    const r = await skills.skillSend({ from, to, amount });
    return json(res, r);
  }

  if (path === '/skills/verify' && req.method === 'POST') {
    const { address } = body;
    if (!address) return error(res, 'address required');
    const r = await skills.skillVerify(address);
    return json(res, r);
  }

  if (path === '/skills/brain' && req.method === 'GET') {
    const r = await skills.skillBrainState();
    return json(res, r);
  }

  if (path === '/skills/compute' && req.method === 'POST') {
    const { prompt, model } = body;
    if (!prompt) return error(res, 'prompt required');
    const result = await delegateGenerate({ prompt, model });
    const text = result.response || result.message?.content || JSON.stringify(result);
    return json(res, { text, data: result });
  }

  if (path === '/skills/omniston' && req.method === 'GET') {
    const address = q.get('address');
    if (!address) return error(res, 'address required');
    const signal = await analyzeOmnistonActivity(address, {
      toncenterKey: process.env.TONCENTER_API_KEY,
    });
    const lines = [
      `*Omniston Signal* for \`${address}\``,
      `Human-like: *${signal.result}*`,
      `Swaps (30d): ${signal.details.swapLast30d}`,
      `Total swaps: ${signal.details.swapCount}`,
      `Pattern: ${signal.details.isHighFrequency ? 'high-frequency (bot-like)' : signal.details.isUniform ? 'uniform (bot-like)' : 'irregular (human-like)'}`,
    ];
    return json(res, { text: lines.join('\n'), data: signal });
  }

  if (path === '/skills/identity' && req.method === 'GET') {
    const address = q.get('address');
    if (!address) return error(res, 'address required');
    if (!ihAgent) return error(res, 'IDENTITY_HUB_API_KEY not configured', 503);
    const profiles = await ihAgent.resolveSocialIdentity(address);
    if (!profiles?.length) {
      return json(res, { text: `No social identity found for \`${address}\``, data: [] });
    }
    const lines = [`*Social Identity* for \`${address}\``];
    for (const p of profiles) {
      lines.push(`Agent: ${p.displayName || p.agentName}`);
      for (const s of p.socialAccounts) {
        lines.push(`  • ${s.platform}: ${s.handle || s.url || '?'}`);
      }
    }
    return json(res, { text: lines.join('\n'), data: profiles });
  }

  return error(res, 'Not found', 404);
}

export function startSkillServer(port = 4000) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      cors(res);
      if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
      try {
        const urlObj = new URL(req.url, `http://${req.headers.host}`);
        const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await parseBody(req) : {};
        await handleRequest(req, res, urlObj, body);
      } catch (e) {
        if (!res.headersSent) error(res, e.message, 500);
      }
    });

    server.listen(port, () => {
      console.log(`[skills] Mira skill server listening on http://localhost:${port}`);
      console.log(`[skills] OpenAPI manifest: http://localhost:${port}/openapi.json`);
      resolve(server);
    });

    server.on('error', reject);
  });
}

// ─── Standalone runner ────────────────────────────────────────────────────────

if (process.argv[1]?.endsWith('server.js')) {
  const port = parseInt(process.env.SKILLS_PORT || '4000');
  startSkillServer(port).catch(e => { console.error(e.message); process.exit(1); });
}
