/**
 * IdentityHub full user scrape
 *
 * Cycles through all 1296 two-character query combinations (aa–99,
 * case-insensitive: a–z + 0–9) against GET /users/search?q=&count=100,
 * paginates each query to exhaustion, deduplicates by user ID, and
 * appends new rows to identityhub-users.csv.
 *
 * Safe to interrupt and re-run — already-seen IDs are loaded from the
 * existing CSV so no duplicates are added and no queries are re-run
 * unnecessarily.
 *
 * Usage:
 *   IH_TOKEN=eyJ... node scripts/scrape-identityhub.js
 *
 * The token is your IdentityHub session JWT (grab from browser DevTools →
 * Network → any /users/search request → Authorization header).
 * It expires after 7 days; re-export a fresh one if you get 401 errors.
 */

import { createReadStream, createWriteStream, existsSync } from 'fs';
import { createInterface } from 'readline';
import { performance } from 'perf_hooks';

const BASE    = 'https://api.identityhub.app';
const TOKEN   = process.env.IH_TOKEN;
const OUT     = 'identityhub-users.csv';
const DELAY   = 250;   // ms between requests (polite baseline)
const TIMEOUT = 18000; // per-request timeout

if (!TOKEN) {
  console.error('Error: IH_TOKEN env var required.');
  console.error('  export IH_TOKEN=eyJ...');
  console.error('  node scripts/scrape-identityhub.js');
  process.exit(1);
}

// ─── All 2-char query combinations: a-z then 0-9 ────────────────────────────

const CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'.split('');
const ALL_QUERIES = CHARS.flatMap(a => CHARS.map(b => a + b)); // 1296 total

// ─── Load already-seen IDs from existing CSV (resume support) ────────────────

async function loadSeenIds(file) {
  const seen = new Set();
  if (!existsSync(file)) return seen;
  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  let first = true;
  for await (const line of rl) {
    if (first) { first = false; continue; } // skip header
    const id = line.split(',')[2];
    if (id) seen.add(id);
  }
  return seen;
}

// ─── HTTP ────────────────────────────────────────────────────────────────────

async function search(q, offset) {
  const url = `${BASE}/users/search?q=${encodeURIComponent(q)}&count=100&offset=${offset}`;
  const res = await fetch(url, {
    headers: {
      accept: 'application/json',
      authorization: `Bearer ${TOKEN}`,
      origin: 'https://identityhub.app',
      referer: 'https://identityhub.app/',
    },
    signal: AbortSignal.timeout(TIMEOUT),
  });

  if (res.status === 304) return { items: [], hasMore: false };
  if (res.status === 401) throw new Error('401 Unauthorized — token expired, refresh IH_TOKEN');
  if (res.status === 429) {
    const retry = parseInt(res.headers.get('retry-after') || '5');
    throw Object.assign(new Error('429 rate limited'), { retryAfter: retry });
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} on q=${q} offset=${offset}`);

  const data = await res.json();
  // Response: { success, data: { items: [ { user: {...}, match: ... } ], total, hasMore } }
  const rawItems = data.data?.items ?? data.items ?? [];
  const items = rawItems.map(i => i.user ?? i); // unwrap nested user object
  const hasMore = !!(data.data?.hasMore ?? data.hasMore ?? false);
  const total = data.data?.total ?? data.total ?? null;
  return { items, hasMore, total };
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ─── CSV helpers ──────────────────────────────────────────────────────────────

function csvEscape(v) {
  if (v == null) return '';
  const s = String(v);
  return s.includes(',') || s.includes('"') || s.includes('\n')
    ? `"${s.replace(/"/g, '""')}"` : s;
}

function toRow(u) {
  const tags = (u.tags ?? []).map(t => `${t.tag ?? t.type ?? t}:${t.tier ?? ''}`).join('|');
  return [
    u.username    ?? '',
    u.displayName ?? '',
    u.id          ?? '',
    u.status      ?? '',
    tags,
    u.bio?.replace(/[\r\n]+/g, ' ').slice(0, 150) ?? '',
  ].map(csvEscape).join(',');
}

const HEADER = 'username,displayName,id,status,tags,bio';

// ─── Progress display ─────────────────────────────────────────────────────────

function progress(done, total, found, startMs) {
  const pct = ((done / total) * 100).toFixed(1);
  const elapsed = (performance.now() - startMs) / 1000;
  const rate = done / elapsed;
  const eta = rate > 0 ? ((total - done) / rate).toFixed(0) : '?';
  process.stdout.write(
    `\r[${pct.padStart(5)}%] ${done}/${total} queries · ${found} users · ETA ${eta}s   `
  );
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const seen = await loadSeenIds(OUT);
  console.log(`Resuming — ${seen.size} users already in ${OUT}`);

  const out = createWriteStream(OUT, { flags: existsSync(OUT) ? 'a' : 'w' });
  if (!existsSync(OUT) || seen.size === 0) out.write(HEADER + '\n');

  let newUsers = 0;
  let queryDone = 0;
  const startMs = performance.now();

  for (const q of ALL_QUERIES) {
    let offset = 0;
    let hasMore = true;

    while (hasMore) {
      let retries = 0;
      while (true) {
        try {
          const { items, hasMore: more } = await search(q, offset);
          hasMore = more && items.length === 100;

          for (const u of items) {
            const id = u.id;
            if (!id || seen.has(id)) continue;
            seen.add(id);
            out.write(toRow(u) + '\n');
            newUsers++;
          }

          if (items.length < 100) hasMore = false;
          offset += 100;
          await sleep(DELAY);
          break;
        } catch (err) {
          if (err.retryAfter) {
            const wait = (err.retryAfter + 1) * 1000;
            process.stdout.write(`\n[rate limit] waiting ${err.retryAfter}s…`);
            await sleep(wait);
            continue;
          }
          if (err.message.startsWith('401')) { out.end(); throw err; }
          retries++;
          if (retries > 3) { console.error(`\nSkipping q=${q}: ${err.message}`); hasMore = false; break; }
          await sleep(1000 * retries);
        }
      }
    }

    queryDone++;
    progress(queryDone, ALL_QUERIES.length, seen.size, startMs);
  }

  out.end();
  process.stdout.write('\n');
  console.log(`Done. ${newUsers} new users added. Total unique: ${seen.size}. Saved to ${OUT}`);
}

main().catch(e => { console.error('\n' + e.message); process.exit(1); });
