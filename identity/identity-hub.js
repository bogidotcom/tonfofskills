/**
 * IdentityHub Signal
 * https://docs.identityhub.app/api-reference
 *
 * Open API — no auth required for user/collection endpoints.
 *
 * Two lookup paths:
 *
 * 1. Username-based (primary): PoH network usernames map 1:1 to IdentityHub
 *    usernames. GET /users/{username} returns the full public profile including
 *    social accounts, scores across 5 dimensions, tags, badges, and
 *    contributorPercentile — all strong human-activity indicators.
 *
 * 2. Collection-based: Given a TON SBT badge collection address, fetch holders
 *    via GET /collections/{address}/holders and check if a username appears.
 *    SBT badges are non-transferable and earned via real human participation
 *    (hackathons, contests, contributions) — a wallet holding them is very
 *    likely human.
 *
 * Signal emitted to brain:
 *   methodId: "identity_hub_reputation"
 *   result: true  — has social links, scores, badges, or earned tags
 *   result: false — no IdentityHub presence found
 */

import { submitBrainSyncEvent } from '../skills/miner-client.js';

const IH_BASE = 'https://api.identityhub.app';

// Known IdentityHub SBT collections worth checking.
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
  return res.json();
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

  const socialAccounts = profile.socialAccounts || [];
  const tags           = profile.tags || [];
  const inEcosystemSince = profile.inEcosystemSince || null;
  const contributorPercentile = profile.contributorPercentile ?? null;

  // Badge count across all collections
  const badgeTotal = badges
    ? Object.values(badges).reduce((sum, col) => sum + (Array.isArray(col) ? col.length : (col?.count ?? 0)), 0)
    : 0;

  // Aggregate score across all dimensions
  const scoreSum = scores
    ? Object.values(scores).reduce((sum, dim) => sum + (dim?.score ?? dim ?? 0), 0)
    : (profile.scores ? Object.values(profile.scores).reduce((s, v) => s + (v?.score ?? v ?? 0), 0) : 0);

  const holdsKnownSBT = Object.values(collections).some(Boolean);

  // Human if: any social link, OR any score, OR holds an SBT, OR has ecosystem tags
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
      displayName: profile.displayName,
      inEcosystemSince,
      socialAccounts: socialAccounts.map(s => ({ platform: s.platform, handle: s.handle || s.username })),
      socialCount: socialAccounts.length,
      tags: tags.map(t => t.type || t),
      badgeTotal,
      scoreSum: Math.round(scoreSum),
      contributorPercentile,
      knownCollections: collections,
      holdsKnownSBT,
    },
  };
}

// ─── IdentityHubSignal class (for use from index.js + mira/server.js) ─────────

export class IdentityHubSignal {
  constructor({ minerUrl } = {}) {
    this.minerUrl = minerUrl;
  }

  async analyze(username) {
    return analyzeUsername(username);
  }

  async pushToBrain(username, signal) {
    if (!this.minerUrl) return;
    const event = {
      type: 'external-signal',
      data: {
        address: username,
        signalId: signal.methodId,
        result: signal.result,
        details: signal.details,
        source: 'identity-hub',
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
    `*IdentityHub Reputation* — \`${d.username}\``,
    `Human-like: *${signal.result}*`,
  ];
  if (d.displayName) lines.push(`Name: ${d.displayName}`);
  if (d.inEcosystemSince) lines.push(`In ecosystem since: ${d.inEcosystemSince.slice(0, 10)}`);
  if (d.socialCount > 0) {
    lines.push(`Social accounts (${d.socialCount}): ${d.socialAccounts.map(s => `${s.platform}:${s.handle}`).join(', ')}`);
  }
  if (d.badgeTotal > 0) lines.push(`Badges: ${d.badgeTotal}`);
  if (d.scoreSum > 0) lines.push(`Score total: ${d.scoreSum}`);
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
