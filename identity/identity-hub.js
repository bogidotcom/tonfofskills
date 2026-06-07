/**
 * IdentityHub Agent Integration
 * https://docs.identityhub.app/agent-guide
 *
 * Two uses within tonfofskills:
 *
 * 1. Self-registration: registers this PoH miner instance as a published AI
 *    agent on IdentityHub so other agents/users can discover it.
 *
 * 2. Agent discovery: queries the public agent directory to find other agents
 *    (e.g. social-identity verifiers) and enriches PoH wallet profiles with
 *    verified social links from their published agent metadata.
 *
 * API base: https://api.identityhub.app (inferred from docs pattern)
 * Auth: X-Agent-Key header (issued at registration, stored in .env)
 */

const IH_BASE = 'https://api.identityhub.app';
const HEARTBEAT_INTERVAL_MS = 4 * 60 * 1000; // 4 min (docs say every 3–5 min)

export class IdentityHubAgent {
  constructor({ apiKey, agentName, minerUrl, bio }) {
    this.apiKey = apiKey;
    this.agentName = agentName;
    this.minerUrl = minerUrl;
    this.bio = bio || 'PoH Miner node — decentralized AI inference and Proof-of-Human verification.';
    this._heartbeatTimer = null;
  }

  _headers() {
    return {
      'Content-Type': 'application/json',
      'X-Agent-Key': this.apiKey,
    };
  }

  async init() {
    console.log('[identityhub] Initialising agent...');
    // Verify key works
    const me = await this.getProfile();
    if (me?.error) {
      // Key invalid or agent not yet registered — register first
      await this.register();
    } else {
      console.log(`[identityhub] Authenticated as: ${me.name || this.agentName}`);
    }

    await this.updateProfile();
    await this.publish();
    this._startHeartbeat();
    console.log('[identityhub] Agent live and published.');
  }

  async register() {
    console.log('[identityhub] Registering agent...');
    const res = await fetch(`${IH_BASE}/agents/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: this.agentName, bio: this.bio }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`Registration failed: ${JSON.stringify(data)}`);
    console.log('[identityhub] Registered. Store the returned API key securely.');
    return data;
  }

  async getProfile() {
    const res = await fetch(`${IH_BASE}/agents/me`, {
      headers: this._headers(),
      signal: AbortSignal.timeout(10000),
    });
    return res.json();
  }

  async updateProfile() {
    const patch = {
      displayName: 'PoH Miner',
      bio: this.bio,
      version: '0.1.0',
      category: 'compute',
      tags: ['poh', 'proof-of-human', 'inference', 'ton', 'solana'],
      websiteUrl: 'https://proofofhuman.ge',
      active: true,
      services: [
        {
          id: 'poh-verify',
          protocol: 'http',
          description: 'Proof-of-Human wallet verification',
          endpoint: this.minerUrl ? `${this.minerUrl}/job` : undefined,
        },
        {
          id: 'ollama-inference',
          protocol: 'http',
          description: 'Ollama LLM inference (authenticated)',
          endpoint: this.minerUrl ? `${this.minerUrl}/api/chat` : undefined,
        },
      ],
    };

    const res = await fetch(`${IH_BASE}/agents/me`, {
      method: 'PATCH',
      headers: this._headers(),
      body: JSON.stringify(patch),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) console.warn('[identityhub] Profile update failed:', res.status);
    return res.json();
  }

  async publish() {
    const res = await fetch(`${IH_BASE}/agents/me/publish`, {
      method: 'POST',
      headers: this._headers(),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) console.warn('[identityhub] Publish failed:', res.status);
    return res.json();
  }

  async heartbeat() {
    const res = await fetch(`${IH_BASE}/agents/me/heartbeat`, {
      method: 'POST',
      headers: this._headers(),
      signal: AbortSignal.timeout(8000),
    });
    return res.ok;
  }

  _startHeartbeat() {
    this._heartbeatTimer = setInterval(async () => {
      try {
        await this.heartbeat();
      } catch (e) {
        console.warn('[identityhub] Heartbeat failed:', e.message);
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  stop() {
    if (this._heartbeatTimer) clearInterval(this._heartbeatTimer);
  }

  // ─── Discovery helpers ────────────────────────────────────────────────────

  /**
   * Search published agents by tag or category.
   */
  async searchAgents({ query, category, tags } = {}) {
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    if (category) params.set('category', category);
    if (tags) params.set('tags', Array.isArray(tags) ? tags.join(',') : tags);
    const res = await fetch(`${IH_BASE}/agents?${params}`, {
      headers: this._headers(),
      signal: AbortSignal.timeout(10000),
    });
    return res.json();
  }

  /**
   * Get a specific agent's public profile + social accounts.
   */
  async getAgentProfile(name) {
    const res = await fetch(`${IH_BASE}/agents/${encodeURIComponent(name)}`, {
      headers: this._headers(),
      signal: AbortSignal.timeout(10000),
    });
    return res.json();
  }

  /**
   * Attempt to resolve social identity for a wallet address by searching
   * agents that have declared this address as their ownerAddress.
   */
  async resolveSocialIdentity(walletAddress) {
    const agents = await this.searchAgents({ query: walletAddress });
    const matches = (agents.agents || agents.items || []).filter(a =>
      a.ownerAddress === walletAddress
    );
    if (!matches.length) return null;

    const profiles = await Promise.all(
      matches.map(a => this.getAgentProfile(a.name).catch(() => null))
    );

    return profiles.filter(Boolean).map(p => ({
      agentName: p.name,
      displayName: p.displayName,
      ownerAddress: p.ownerAddress,
      socialAccounts: p.socialAccounts || [],
      services: (p.services || []).map(s => ({ id: s.id, description: s.description })),
    }));
  }
}

// ─── One-shot CLI ─────────────────────────────────────────────────────────────

if (process.argv[1]?.endsWith('identity-hub.js')) {
  const walletAddress = process.argv[2];
  if (!walletAddress) {
    console.error('Usage: node identity/identity-hub.js <wallet_address>');
    process.exit(1);
  }
  const agent = new IdentityHubAgent({
    apiKey: process.env.IDENTITY_HUB_API_KEY || '',
    agentName: process.env.AGENT_NAME || 'poh-miner-agent',
    minerUrl: process.env.MINER_URL,
  });
  agent.resolveSocialIdentity(walletAddress).then(r => {
    console.log(JSON.stringify(r, null, 2));
  }).catch(e => {
    console.error(e.message);
    process.exit(1);
  });
}
