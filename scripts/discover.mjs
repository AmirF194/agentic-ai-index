#!/usr/bin/env node
/**
 * Auto-widen the seed. Searches GitHub for popular agentic-AI repos, drops the
 * ones already in data/entries.json or data/dismissed.json, and writes the rest
 * to data/candidates.json as a triage queue. A human promotes candidates into
 * entries.json (assigning a category). Discovery is automated, curation stays human.
 *
 * It also checks every listed repo and reports the ones that are archived or gone.
 *
 * With --issue-body <path>, it writes the text of the monthly triage issue to
 * <path>. The file is only written when there is something to report.
 *
 * Run by .github/workflows/discover.yml on a schedule; also runnable locally:
 *   node scripts/discover.mjs [--issue-body triage.md]
 *
 * Auth: `gh auth token` or $GITHUB_TOKEN (recommended, search is rate-limited).
 * No npm dependencies. Node 18+ only.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ghToken, ghHeaders, fetchRepo, pool, fmtStars } from './github.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CANDIDATES_PATH = join(ROOT, 'data/candidates.json');
const DISMISSED_PATH = join(ROOT, 'data/dismissed.json');
const STAR_THRESHOLD = Number(process.env.DISCOVER_MIN_STARS || 3000);
const PER_PAGE = 50;
const ISSUE_ROWS = 40; // candidates shown in the issue table; the rest are counted
const UA = 'agentic-ai-index-discover';

// Search angles. Each is blind to what the others surface, so together they
// cover more ground than one query. Topic searches are already fairly targeted.
const QUERIES = [
  'topic:ai-agents',
  'topic:llm-agent',
  'topic:agentic',
  'topic:multi-agent',
  'topic:autonomous-agents',
  'topic:ai-agent',
  'topic:llm-agents',
  'topic:agent-framework',
];

// Likely noise: learning material and lists, not tools. These are still written
// to candidates.json (with the reason) and counted in the issue, never dropped silently.
const NOISE_TOPICS = new Set([
  'awesome', 'awesome-list', 'awesome-lists', 'list', 'lists', 'tutorial', 'tutorials',
  'course', 'courses', 'education', 'learning-resources', 'book', 'books',
  'interview', 'interview-questions', 'cheatsheet', 'system-prompts',
]);
const NOISE_TEXT =
  /\b(awesome|curated list|list of|tutorials?|courses?|lessons|learning roadmap|from scratch|interview questions|cheat ?sheet|checklist|tips|best[- ]practices?|leak(?:ed|s)?|guides?)\b|free (?:llm |gpt )?api|教程|指南|入门|速成|免费/i;

function noiseReason(c) {
  const topic = c.topics.find((t) => NOISE_TOPICS.has(t));
  if (topic) return `topic "${topic}"`;
  const m = c.description.match(NOISE_TEXT);
  if (m) return `description says "${m[0]}"`;
  return '';
}

function readJson(path, fallback) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback;
}

async function search(query, token) {
  const url =
    'https://api.github.com/search/repositories?q=' +
    encodeURIComponent(`${query} stars:>${STAR_THRESHOLD} archived:false`) +
    `&sort=stars&order=desc&per_page=${PER_PAGE}`;
  let res;
  try {
    res = await fetch(url, { headers: ghHeaders(token, UA) });
  } catch (e) {
    console.warn(`  ${query}: network error ${e.message}`);
    return [];
  }
  if (res.status === 403 || res.status === 429) {
    console.warn(`  ${query}: rate limited`);
    return [];
  }
  if (!res.ok) {
    console.warn(`  ${query}: HTTP ${res.status}`);
    return [];
  }
  const j = await res.json();
  return (j.items || []).map((r) => ({
    repo: r.full_name,
    stars: r.stargazers_count,
    language: r.language || '',
    description: (r.description || '').replace(/\s+/g, ' ').trim(),
    topics: r.topics || [],
    matched: query,
  }));
}

/** Make untrusted text safe for a Markdown table cell in a GitHub issue. */
function cell(text, max = 100) {
  let t = text.length > max ? text.slice(0, max - 3).trimEnd() + '...' : text;
  return t
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/@/g, '@​') // a zero-width space after @ stops GitHub from pinging anyone
    .replace(/#(\d)/g, '#​$1'); // and stops #123 from linking to this repo's issues
}

function issueBody({ today, shown, hiddenCount, newCount, noise, gone, checkFailed }) {
  const lines = [
    `Monthly triage for the Agentic AI Index, written by the discover job on ${today}.`,
    '',
  ];
  if (gone.length || checkFailed) {
    lines.push(`## Listed projects that are archived or gone (${gone.length})`, '');
    if (checkFailed) lines.push(`Could not check ${checkFailed} listed repos (rate limit, network or server error). The next run will try again.`, '');
    if (gone.length) {
      lines.push('The README already hides these. Remove them from `data/entries.json`.', '');
      for (const g of gone) lines.push(`- \`${g.slug}\`: ${g.reason}`);
      lines.push('');
    }
  }
  if (shown.length) {
    lines.push(
      `## Candidates (${shown.length + hiddenCount}, ${newCount} new since the last run)`,
      '',
      `Repos on agent topics with more than ${STAR_THRESHOLD.toLocaleString('en-US')} stars that are not listed yet.`,
      'Add the ones that belong to `data/entries.json` with a category.',
      'Add the ones that do not belong to `data/dismissed.json`, so they stop showing up here.',
      '',
      '| New | Repo | Stars | Language | Description |',
      '| --- | --- | --- | --- | --- |'
    );
    for (const c of shown) {
      lines.push(
        `| ${c.isNew ? 'new' : ''} | [${c.repo}](https://github.com/${c.repo}) | ${fmtStars(c.stars)} | ${cell(c.language, 20)} | ${cell(c.description)} |`
      );
    }
    lines.push('');
    if (hiddenCount) lines.push(`${hiddenCount} more candidates are in \`data/candidates.json\`.`, '');
  }
  if (noise.length) {
    lines.push(
      `<details><summary>Hidden as likely noise (${noise.length})</summary>`,
      '',
      'Lists, courses and similar. They are in `data/candidates.json` with the reason.',
      ''
    );
    for (const c of noise) lines.push(`- \`${c.repo}\`: ${cell(c.likelyNoise, 60)}`);
    lines.push('', '</details>', '');
  }
  return lines.join('\n');
}

// --- main ---
const args = process.argv.slice(2);
const issuePathArg = args.indexOf('--issue-body');
const issuePath = issuePathArg >= 0 ? args[issuePathArg + 1] : '';
if (issuePathArg >= 0 && !issuePath) {
  console.error('✖ --issue-body needs a file path.');
  process.exit(1);
}

const token = ghToken();
if (!token) console.warn('⚠  No GitHub token; search will be heavily rate-limited.');

const data = JSON.parse(readFileSync(join(ROOT, 'data/entries.json'), 'utf8'));
const listed = new Set(data.entries.map((e) => e.repo.toLowerCase()));
const dismissed = new Set((readJson(DISMISSED_PATH, { repos: [] }).repos || []).map((r) => r.toLowerCase()));
const previous = new Set((readJson(CANDIDATES_PATH, { candidates: [] }).candidates || []).map((c) => c.repo.toLowerCase()));

console.log(`Searching ${QUERIES.length} angles for repos >${STAR_THRESHOLD}★ not already listed…`);
const found = new Map(); // lowercased repo -> candidate (best/first hit wins)
for (const q of QUERIES) {
  const hits = await search(q, token);
  for (const h of hits) {
    const key = h.repo.toLowerCase();
    if (listed.has(key) || dismissed.has(key)) continue;
    if (!found.has(key)) found.set(key, h);
  }
}

const candidates = [...found.values()]
  .sort((a, b) => b.stars - a.stars)
  .map(({ topics, ...c }) => {
    const reason = noiseReason({ ...c, topics });
    return reason ? { ...c, likelyNoise: reason } : c;
  });
const today = new Date().toISOString().slice(0, 10);
writeFileSync(
  CANDIDATES_PATH,
  JSON.stringify(
    {
      generatedAt: today,
      minStars: STAR_THRESHOLD,
      note: 'Triage queue: repos discovered automatically, NOT yet vetted or categorized. Promote good ones into entries.json with a category; add the rest to dismissed.json. Entries with likelyNoise matched the noise filter in scripts/discover.mjs.',
      count: candidates.length,
      candidates,
    },
    null,
    2
  ) + '\n'
);
const real = candidates.filter((c) => !c.likelyNoise);
const noise = candidates.filter((c) => c.likelyNoise);
console.log(`✓ ${candidates.length} candidates written to data/candidates.json (${noise.length} look like noise)`);
for (const c of real.slice(0, 10)) console.log(`   ${String(c.stars).padStart(7)}★  ${c.repo}`);

// Health check of every listed repo: archived, deleted, or unreachable.
console.log(`Checking ${data.entries.length} listed repos...`);
const checks = await pool(data.entries, 8, (e) => fetchRepo(e.repo, token, UA));
const isGone = (r) => r.archived || (r.error && r.error.startsWith('404'));
const gone = checks.filter(isGone).map((r) => ({ slug: r.slug, reason: r.archived ? 'archived' : r.error }));
const checkFailed = checks.filter((r) => r.error && !isGone(r)).length; // rate limit, network, 5xx
for (const g of gone) console.log(`   ✖ ${g.slug}: ${g.reason}`);
if (checkFailed) console.warn(`  ${checkFailed} listed repos could not be checked.`);

if (issuePath) {
  if (!real.length && !gone.length && !checkFailed) {
    console.log('Nothing to triage; no issue body written.');
  } else {
    const shown = real.slice(0, ISSUE_ROWS).map((c) => ({ ...c, isNew: !previous.has(c.repo.toLowerCase()) }));
    const newCount = real.filter((c) => !previous.has(c.repo.toLowerCase())).length;
    writeFileSync(
      issuePath,
      issueBody({ today, shown, hiddenCount: real.length - shown.length, newCount, noise, gone, checkFailed })
    );
    console.log(`✓ Triage issue body written to ${issuePath}`);
  }
}
