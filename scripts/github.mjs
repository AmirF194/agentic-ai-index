/**
 * Small GitHub helpers shared by generate.mjs, discover.mjs and check-entries.mjs.
 * No npm dependencies. Node 18+ only.
 */
import { execSync } from 'node:child_process';

/** A token from `gh auth token`, else $GITHUB_TOKEN, else '' (anonymous, rate-limited). */
export function ghToken() {
  try {
    return execSync('gh auth token', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return process.env.GITHUB_TOKEN || '';
  }
}

export function ghHeaders(token, userAgent) {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': userAgent };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

/**
 * Live metadata for one repo. Renamed repos are followed (fetch follows the
 * redirect). On failure returns { slug, error } instead of throwing, with
 * gone: true when the repo will not come back by itself (deleted, or blocked by
 * GitHub, for example after a DMCA notice) and rateLimited: true for rate limits.
 */
export async function fetchRepo(slug, token, userAgent = 'agentic-ai-index') {
  let res;
  try {
    res = await fetch(`https://api.github.com/repos/${slug}`, { headers: ghHeaders(token, userAgent) });
  } catch (e) {
    return { slug, error: `network: ${e.message}` };
  }
  if (res.status === 404) return { slug, error: '404 (deleted)', gone: true };
  if (res.status === 451 || res.status === 403) {
    // A blocked repo answers 451, or 403 with a "block" object. A plain 403 is a rate limit.
    let body = {};
    try {
      body = await res.json();
    } catch {}
    if (res.status === 451 || body.block) {
      return { slug, error: `blocked by GitHub (${(body.block && body.block.reason) || res.status})`, gone: true };
    }
  }
  if (res.status === 403 || res.status === 429) return { slug, error: `${res.status} (rate limited)`, rateLimited: true };
  if (!res.ok) return { slug, error: `HTTP ${res.status}` };
  const j = await res.json();
  return {
    slug,
    fullName: j.full_name,
    url: j.html_url,
    description: (j.description || '').replace(/\s+/g, ' ').trim(),
    stars: j.stargazers_count ?? 0,
    language: j.language || '',
    archived: !!j.archived,
  };
}

/** Run fn over items with at most `size` calls in flight. Keeps input order. */
export async function pool(items, size, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (cursor < items.length) {
        const i = cursor++;
        out[i] = await fn(items[i], i);
      }
    })
  );
  return out;
}

/** 950 -> "950", 1500 -> "1.5k", 1200000 -> "1.2M". */
export function fmtStars(n) {
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'k';
  return String(n);
}
