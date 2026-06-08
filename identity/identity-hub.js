/**
 * IdentityHub integration
 * https://docs.identityhub.app/agent-guide
 * https://docs.identityhub.app/api-reference
 *
 * Two responsibilities:
 *
 * A. Agent self-registration (Flow A):
 *    On first run, calls POST /agents/register with no auth and receives an
 *    ak_... API key shown only once. The key is persisted to
 *    ~/.poh-miner/identityhub-agent.json and reused on subsequent starts.
 *    The human owner claims the agent separately at identityhub.app using
 *    the claim code returned at registration.
 *
 * B. User reputation signal (open, no key):
 *    1. Username lookup — GET /users/{username} returns social accounts,
 *       5-dimension scores, contributorPercentile, and ecosystem tags.
 *    2. Collection holders — GET /collections/{address}/holders paginates
 *       holders of known TON SBT collections and checks for username presence.
 *       SBTs are non-transferable and earned via real human activity.
 *
 * Signal: methodId "identity_hub_reputation", result true/false, full details.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { submitBrainSyncEvent } from '../skills/miner-client.js';

const IH_BASE = 'https://api.identityhub.app';
const KEY_PATH = join(homedir(), '.poh-miner', 'identityhub-agent.json');
const HEARTBEAT_MS = 4 * 60 * 1000;

// ─── Agent self-registration (Flow A) ────────────────────────────────────────

function loadStoredAgent() {
  if (!existsSync(KEY_PATH)) return null;
  try { return JSON.parse(readFileSync(KEY_PATH, 'utf8')); } catch { return null; }
}

function storeAgent(data) {
  mkdirSync(join(homedir(), '.poh-miner'), { recursive: true });
  writeFileSync(KEY_PATH, JSON.stringify(data, null, 2), 'utf8');
}

async function post(path, body, apiKey) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (apiKey) headers['X-Agent-Key'] = apiKey;
  const res = await fetch(`${IH_BASE}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  return res.json();
}

async function patch(path, body, apiKey) {
  const res = await fetch(`${IH_BASE}${path}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Agent-Key': apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
  });
  return res.json();
}

/**
 * Ensure this PoH miner is registered as an IdentityHub agent.
 * - First run: registers, saves key + claim code, returns { apiKey, claimCode, agentId }.
 * - Subsequent runs: loads from ~/.poh-miner/identityhub-agent.json.
 *
 * After registration the human owner should visit identityhub.app/settings/agents
 * and enter the claim code to link the agent to their account.
 */
export async function ensureAgentRegistered({ agentName, minerUrl, bio } = {}) {
  const stored = loadStoredAgent();
  if (stored?.apiKey) {
    console.log(`[identityhub] Agent already registered: ${stored.agentId || stored.agentName}`);
    return stored;
  }

  let name = agentName || `poh-miner-${Date.now()}`;
  console.log(`[identityhub] Registering new agent "${name}"...`);

  const BIO = bio || 'PoH Miner — decentralized Proof-of-Human verification and AI inference on TON.';

  let reg = await post('/agents/register', { name, bio: BIO });

  // If the name is taken (previous run registered but key was never saved), retry with a suffix
  if (!reg.success && (reg.code === 'AGENT_NAME_TAKEN' || reg.error?.toLowerCase().includes('already taken'))) {
    const suffix = Math.random().toString(36).slice(2, 6);
    name = `${name}-${suffix}`;
    console.log(`[identityhub] Name taken, retrying as "${name}"...`);
    reg = await post('/agents/register', { name, bio: BIO });
  }

  // API wraps the payload in a `data` envelope: { success: true, data: { apiKey, ... } }
  const payload = (reg.success && reg.data) ? reg.data : reg;

  if (!payload.apiKey && !payload.key) {
    throw new Error(`Registration failed: ${JSON.stringify(reg)}`);
  }

  const record = {
    apiKey:    payload.apiKey || payload.key,
    agentId:   payload.id || payload.agentId,
    agentName: payload.name || name,
    claimCode: payload.claimCode,
    claimExpiresAt: payload.claimExpiresAt,
    registeredAt: new Date().toISOString(),
  };

  storeAgent(record);

  console.log('[identityhub] Agent registered and key saved to', KEY_PATH);
  if (record.claimCode) {
    console.log(`[identityhub] Claim code: ${record.claimCode}`);
    console.log('[identityhub] → Visit https://identityhub.app/settings/agents to link this agent to your account.');
  }

  // Publish the agent immediately
  await patch('/agents/me', {
    displayName: 'PoH Miner',
    bio: record.bio,
    category: 'compute',
    tags: ['poh', 'proof-of-human', 'ton', 'inference'],
    websiteUrl: 'https://proofofhuman.ge',
    active: true,
    ...(minerUrl ? {
      services: [
        { id: 'poh-verify',      protocol: 'http', description: 'Proof-of-Human wallet verification', endpoint: `${minerUrl}/job` },
        { id: 'ollama-inference', protocol: 'http', description: 'Ollama LLM inference (authenticated)',  endpoint: `${minerUrl}/api/chat` },
      ],
    } : {}),
  }, record.apiKey);

  await post('/agents/me/publish', {}, record.apiKey);
  console.log('[identityhub] Agent profile published.');

  return record;
}

/**
 * Send a heartbeat to keep the agent online.
 * Call this every ~4 minutes from a long-running process.
 */
export async function sendHeartbeat(apiKey) {
  const key = apiKey || loadStoredAgent()?.apiKey;
  if (!key) return false;
  const res = await fetch(`${IH_BASE}/agents/me/heartbeat`, {
    method: 'POST',
    headers: { 'X-Agent-Key': key, Accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  return res.ok;
}

// ─── Inbound job polling ──────────────────────────────────────────────────────

/**
 * Poll GET /agents/me/jobs for tasks delegated by other agents.
 * Returns array of pending jobs, or [] if the endpoint isn't available yet.
 */
export async function pollInboundJobs(apiKey) {
  const key = apiKey || loadStoredAgent()?.apiKey;
  if (!key) return [];
  try {
    const res = await fetch(`${IH_BASE}/agents/me/jobs`, {
      headers: { 'X-Agent-Key': key, Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 404) return [];
    if (!res.ok) return [];
    const data = await res.json();
    return data.items || data.jobs || [];
  } catch {
    return [];
  }
}

/**
 * Acknowledge / complete a job after processing it.
 */
export async function completeJob(jobId, result, apiKey) {
  const key = apiKey || loadStoredAgent()?.apiKey;
  if (!key) return;
  await fetch(`${IH_BASE}/agents/me/jobs/${jobId}/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Agent-Key': key, Accept: 'application/json' },
    body: JSON.stringify({ result }),
    signal: AbortSignal.timeout(10000),
  }).catch(() => {});
}

// ─── Connected agents directory ───────────────────────────────────────────────

/**
 * List IdentityHub agents related to PoH (by tag or category).
 * Used by /agents Telegram command and the Mira discovery skill.
 */
export async function listConnectedAgents({ category = 'compute', tags = 'poh,proof-of-human', limit = 10 } = {}) {
  const params = new URLSearchParams({ category, tags, pageSize: limit });
  const res = await fetch(`${IH_BASE}/agents?${params}`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) return [];
  const data = await res.json();
  return (data.items || data.agents || []).slice(0, limit);
}

/**
 * Update this agent's profile on IdentityHub with latest miner stats.
 * Called after each successful PoH verification to keep the profile current.
 */
export async function updateAgentStats({ verificationsTotal, lastVerifiedAt, minerUrl } = {}) {
  const stored = loadStoredAgent();
  if (!stored?.apiKey) return;
  const bio = [
    'PoH Miner — decentralized Proof-of-Human verification and AI inference on TON.',
    verificationsTotal != null ? `Verifications completed: ${verificationsTotal}.` : '',
    lastVerifiedAt ? `Last verified: ${new Date(lastVerifiedAt).toISOString().slice(0, 10)}.` : '',
  ].filter(Boolean).join(' ');
  await patch('/agents/me', {
    bio,
    active: true,
    ...(minerUrl ? {
      services: [
        { id: 'poh-verify',       protocol: 'http', description: 'Proof-of-Human wallet verification', endpoint: `${minerUrl}/job` },
        { id: 'ollama-inference', protocol: 'http', description: 'Ollama LLM inference (authenticated)', endpoint: `${minerUrl}/api/chat` },
      ],
    } : {}),
  }, stored.apiKey).catch(e => console.warn('[identityhub] Stats update failed:', e.message));
}

// ─── Known IdentityHub SBT collections worth checking.
// Keys are human-readable names; values are TON contract addresses.
// Add more as the ecosystem grows.
export const KNOWN_COLLECTIONS = {
  'ton-builders': 'EQBSrNOQDScGAZmFy25X3bNhPPb2ACH9ow2D5HdEFgJQdKBG',
  'hack-ton-berfest': 'EQD1Ql9MSgbhDFPOXtGP6DkgJwF8F_r5dCc5s1LkVWkZK9j1',
};

async function get(path) {
  const res = await fetch(`${IH_BASE}${path}`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(12000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`IdentityHub ${res.status} on ${path}`);
  const json = await res.json();
  // Unwrap { success, data } envelope used by all user endpoints
  return (json.success && json.data !== undefined) ? json.data : json;
}

// ─── Approach 1: username lookup ─────────────────────────────────────────────

/**
 * Fetch full public profile for a username.
 * Returns UserPublicProfile shape:
 *   id, username, displayName, bio, avatar, website, status,
 *   inEcosystemSince, tags[], scores{}, contributorPercentile,
 *   socialAccounts[]
 */
export async function getUserProfile(username) {
  return get(`/users/${encodeURIComponent(username)}`);
}

/**
 * Fetch per-dimension score breakdown.
 * Dimensions: Developer, Builder, Contributor, Telegram, Identity
 */
export async function getUserScores(username) {
  return get(`/users/${encodeURIComponent(username)}/scores`);
}

/**
 * Fetch badges owned by a user, grouped by collection.
 */
export async function getUserBadges(username) {
  return get(`/users/${encodeURIComponent(username)}/badges`);
}

// ─── Approach 2: collection holders ──────────────────────────────────────────

/**
 * Check if `username` holds a badge from `collectionAddress`.
 * Paginates up to `maxPages` to find a match.
 */
export async function isCollectionHolder(collectionAddress, username, { maxPages = 5 } = {}) {
  for (let page = 1; page <= maxPages; page++) {
    const data = await get(`/collections/${collectionAddress}/holders?page=${page}&pageSize=100`);
    if (!data) return false;
    const items = data.data?.items || data.items || [];
    if (items.some(h => h.username === username)) return true;
    if (!data.data?.hasMore && !data.hasMore) break;
  }
  return false;
}

/**
 * Check membership across all KNOWN_COLLECTIONS for a username.
 * Returns { [collectionName]: boolean }
 */
export async function checkKnownCollections(username) {
  const results = await Promise.allSettled(
    Object.entries(KNOWN_COLLECTIONS).map(async ([name, addr]) => ({
      name,
      holds: await isCollectionHolder(addr, username),
    }))
  );
  return Object.fromEntries(
    results
      .filter(r => r.status === 'fulfilled')
      .map(r => [r.value.name, r.value.holds])
  );
}

// ─── Signal computation ───────────────────────────────────────────────────────

/**
 * Full signal analysis for a PoH username.
 * Runs both username lookup and collection checks in parallel.
 */
export async function analyzeUsername(username) {
  const [profileResult, badgesResult, scoresResult, collectionsResult] = await Promise.allSettled([
    getUserProfile(username),
    getUserBadges(username),
    getUserScores(username),
    checkKnownCollections(username),
  ]);

  const profile   = profileResult.status   === 'fulfilled' ? profileResult.value   : null;
  const badges    = badgesResult.status    === 'fulfilled' ? badgesResult.value    : null;
  const scores    = scoresResult.status    === 'fulfilled' ? scoresResult.value    : null;
  const collections = collectionsResult.status === 'fulfilled' ? collectionsResult.value : {};

  if (!profile) {
    return {
      methodId: 'identity_hub_reputation',
      result: false,
      details: { username, found: false },
    };
  }

  const socialAccounts     = profile.socialAccounts || [];
  const tags               = profile.tags || [];
  const inEcosystemSince   = profile.inEcosystemSince || null;
  const contributorPercentile = profile.contributorPercentile ?? null;
  const status             = profile.status || null;
  const bio                = profile.bio?.replace(/[\r\n]+/g, ' ').trim() || null;

  // Badges: { success, data: { items, total } } already unwrapped to { items, total }
  const badgeTotal = badges?.total ?? (badges?.items?.length ?? 0);

  // /scores returns { developer: { score, percentile, breakdown }, ... }
  // profile.scores returns flat { developer: 44.4, ... }
  const rawScores = scores ?? {};
  const flatScores = Object.fromEntries(
    Object.entries(rawScores).map(([k, v]) => [k, typeof v === 'object' ? v?.score ?? 0 : Number(v) || 0])
  );
  // Fall back to profile.scores if /scores returned nothing useful
  const effectiveScores = Object.keys(flatScores).length > 0 ? flatScores : (profile.scores ?? {});
  const scoreSum = Object.values(effectiveScores).reduce((s, v) => s + (Number(v) || 0), 0);

  // Per-dimension percentiles (only available from /scores endpoint)
  const scorePercentiles = Object.fromEntries(
    Object.entries(rawScores)
      .filter(([, v]) => typeof v === 'object' && v?.percentile != null)
      .map(([k, v]) => [k, v.percentile])
  );

  const holdsKnownSBT = Object.values(collections).some(Boolean);

  // Human if: has social link, non-zero score, badges, SBT, or earned tags
  const result = socialAccounts.length > 0
    || scoreSum > 0
    || badgeTotal > 0
    || holdsKnownSBT
    || tags.length > 0;

  return {
    methodId: 'identity_hub_reputation',
    result,
    details: {
      username,
      found: true,
      displayName:  profile.displayName || null,
      status,
      bio,
      inEcosystemSince,
      socialAccounts: socialAccounts.map(s => ({
        platform: s.platform?.toLowerCase(),
        handle:   s.username || s.handle || s.url,
        verified: s.verified ?? false,
      })),
      socialCount: socialAccounts.length,
      tags: tags.map(t => `${t.tag ?? t.type ?? t}${t.tier ? `:${t.tier}` : ''}`),
      scores: effectiveScores,
      scorePercentiles,
      scoreSum: Math.round(scoreSum),
      badgeTotal,
      contributorPercentile,
      knownCollections: collections,
      holdsKnownSBT,
    },
  };
}

// ─── IdentityHubSignal class (for use from index.js + mira/server.js) ─────────

export class IdentityHubSignal {
  constructor({ minerUrl, agentName, bio } = {}) {
    this.minerUrl  = minerUrl;
    this.agentName = agentName;
    this.bio       = bio;
    this._heartbeatTimer = null;
  }

  /**
   * Register (or load) the agent and start the heartbeat loop.
   * Safe to call on every startup — idempotent if already registered.
   */
  async initAgent() {
    try {
      const rec = await ensureAgentRegistered({
        agentName: this.agentName,
        minerUrl:  this.minerUrl,
        bio:       this.bio,
      });
      this._startHeartbeat(rec.apiKey);
      this._startJobPolling(rec.apiKey, this.onJob?.bind(this));
      return rec;
    } catch (e) {
      console.warn('[identityhub] Agent init failed (non-fatal):', e.message);
      return null;
    }
  }

  _startHeartbeat(apiKey) {
    if (this._heartbeatTimer) clearInterval(this._heartbeatTimer);
    this._heartbeatTimer = setInterval(async () => {
      try { await sendHeartbeat(apiKey); }
      catch (e) { console.warn('[identityhub] Heartbeat failed:', e.message); }
    }, HEARTBEAT_MS);
  }

  _startJobPolling(apiKey, onJob) {
    if (!onJob) return;
    this._jobTimer = setInterval(async () => {
      try {
        const jobs = await pollInboundJobs(apiKey);
        for (const job of jobs) {
          try {
            const result = await onJob(job);
            await completeJob(job.id, result, apiKey);
          } catch (e) {
            console.warn('[identityhub] Job handler failed:', e.message);
          }
        }
      } catch (e) {
        console.warn('[identityhub] Job poll failed:', e.message);
      }
    }, 30_000);
  }

  stop() {
    if (this._heartbeatTimer) clearInterval(this._heartbeatTimer);
    if (this._jobTimer) clearInterval(this._jobTimer);
  }

  async analyze(username) {
    return analyzeUsername(username);
  }

  async pushToBrain(username, signal) {
    if (!this.minerUrl) return;
    const event = {
      type: 'external-signal',
      data: {
        address:  username,
        signalId: signal.methodId,
        result:   signal.result,
        details:  signal.details,
        source:   'identity-hub',
      },
    };
    try {
      await submitBrainSyncEvent(event, this.minerUrl);
    } catch (e) {
      console.warn('[identityhub] Brain push failed:', e.message);
    }
  }

  async analyzeAndPush(username) {
    const signal = await this.analyze(username);
    await this.pushToBrain(username, signal);
    return signal;
  }
}

// ─── Skill response formatter (used by mira/server.js) ───────────────────────

export function formatSignalText(signal) {
  if (!signal.details.found) {
    return `*IdentityHub* — no profile found for \`${signal.details.username}\``;
  }
  const d = signal.details;
  const lines = [
    `*IdentityHub* — \`${d.username}\`${d.displayName && d.displayName !== d.username ? ` (${d.displayName})` : ''}`,
    `Human signal: *${signal.result ? 'yes' : 'no'}*`,
  ];

  if (d.status)          lines.push(`Status: ${d.status}`);
  if (d.inEcosystemSince) lines.push(`In ecosystem since: ${d.inEcosystemSince.slice(0, 10)}`);
  if (d.bio)             lines.push(`Bio: ${d.bio.slice(0, 100)}`);

  if (d.socialCount > 0) {
    lines.push(`Social (${d.socialCount}): ${d.socialAccounts.map(s => `${s.platform}:${s.handle}`).join(' · ')}`);
  }

  if (d.scores && Object.keys(d.scores).length > 0) {
    const scoreStr = Object.entries(d.scores)
      .filter(([, v]) => v > 0)
      .map(([k, v]) => {
        const pct = d.scorePercentiles?.[k];
        return `${k} ${v}${pct != null ? ` (p${pct})` : ''}`;
      })
      .join(' · ');
    lines.push(`Scores: ${scoreStr || '—'} · total ${d.scoreSum}`);
  }

  if (d.tags?.length > 0) lines.push(`Tags: ${d.tags.join(' · ')}`);
  if (d.badgeTotal > 0)   lines.push(`Badges: ${d.badgeTotal}`);
  if (d.contributorPercentile != null) lines.push(`Contributor percentile: ${d.contributorPercentile}`);
  if (d.holdsKnownSBT) {
    const held = Object.entries(d.knownCollections).filter(([, v]) => v).map(([k]) => k);
    lines.push(`SBT collections: ${held.join(', ')}`);
  }

  return lines.join('\n');
}

// ─── CLI ──────────────────────────────────────────────────────────────────────

if (process.argv[1]?.endsWith('identity-hub.js')) {
  const username = process.argv[2];
  if (!username) {
    console.error('Usage: node identity/identity-hub.js <username>');
    console.error('Example: node identity/identity-hub.js vitalik');
    process.exit(1);
  }
  analyzeUsername(username).then(r => {
    console.log(JSON.stringify(r, null, 2));
  }).catch(e => {
    console.error(e.message);
    process.exit(1);
  });
}
