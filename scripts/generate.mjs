#!/usr/bin/env node
/**
 * Regenerate the entry tables in README.md from data/entries.json.
 *
 * Humans own data/entries.json (which repo, which category). This script owns
 * everything that rots: stars, descriptions, language, and dead-link pruning.
 * It rewrites only the block between the AUTOGEN markers in README.md.
 *
 * With --save-history it also writes data/stars.json, a history of star counts
 * (one snapshot per run date, kept for KEEP_DAYS days). Only the refresh workflow
 * passes it; contributors running this locally leave the history alone. The
 * "Rising this month" section compares today's counts with the newest snapshot
 * that is at least RISING_DAYS old.
 *
 * Auth: uses `gh auth token` if available, else $GITHUB_TOKEN, else anonymous
 * (works but rate-limited). No npm dependencies — Node 18+ only.
 *
 *   node scripts/generate.mjs                  # write README.md
 *   node scripts/generate.mjs --save-history   # also write data/stars.json (refresh workflow)
 *   node scripts/generate.mjs --check          # exit 1 if README would change
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ghToken, fetchRepo, pool, fmtStars } from './github.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const README_PATH = join(ROOT, 'README.md');
const STARS_PATH = join(ROOT, 'data/stars.json');
const START = '<!-- AUTOGEN:START -->';
const END = '<!-- AUTOGEN:END -->';
const CONCURRENCY = 8;
const RISING_DAYS = 28; // compare with a snapshot at least this many days old
const RISING_COUNT = 10; // how many projects the Rising section lists
const KEEP_DAYS = 120; // drop snapshots older than this from data/stars.json
const RISING_TITLE = 'Rising this month';

const CATEGORY_BLURB = {
  'Agent Frameworks & Orchestration':
    'Build and coordinate agents — single-agent loops to multi-agent workflows.',
  'Coding Agents': 'Agents that read, write, and ship code — terminals, IDEs, and CI.',
  'Browser & Computer Use': 'Agents that drive a browser, a desktop, or a sandbox.',
  'Memory & Context': 'Long-term memory, state, and context management for agents.',
  'Tool Use & MCP': 'Tool-calling platforms and the Model Context Protocol ecosystem.',
  'LLM Infrastructure & Gateways':
    'The plumbing agents run on — gateways, routers, runtimes, and programming layers.',
  'Observability & Evaluation':
    'Trace, measure, and evaluate agents in development and production.',
  'Security & Guardrails': 'Guardrails, input/output filtering, and agent security.',
  'Voice & Multimodal Agents': 'Real-time voice, vision, and multimodal agent frameworks.',
  'Research Agents': 'Autonomous research and long-horizon information-gathering agents.',
  'Platforms & Low-Code': 'Visual builders and platforms for shipping agentic apps.',
  'RAG & Data': 'Retrieval, scraping, and data pipelines that feed agents.',
  'Personal AI Assistants': 'General-purpose personal assistants you run yourself.',
};

function anchor(s) {
  // Match GitHub's heading slugger: lowercase, drop punctuation (but not the
  // surrounding spaces), then map each remaining whitespace char to a hyphen
  // WITHOUT collapsing runs, so "A & B" -> "a--b" (double hyphen), same as
  // the rendered heading. Collapsing here would produce dead TOC links.
  return s.toLowerCase().trim().replace(/[^\w\s-]/g, '').replace(/\s/g, '-');
}

function daysBetween(from, to) {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
}

function loadHistory() {
  if (!existsSync(STARS_PATH)) return { snapshots: [] };
  const h = JSON.parse(readFileSync(STARS_PATH, 'utf8'));
  h.snapshots = (h.snapshots || []).sort((a, b) => a.date.localeCompare(b.date));
  return h;
}

/** Top RISING_COUNT listed repos by stars gained since the baseline snapshot, or null. */
function computeRising(history, results, entries, today) {
  const base = [...history.snapshots].reverse().find((s) => daysBetween(s.date, today) >= RISING_DAYS);
  if (!base) return null;
  const rows = [];
  results.forEach((r, i) => {
    if (r.error || r.archived) return;
    const before = base.stars[r.fullName.toLowerCase()];
    if (before == null) return; // not listed (or renamed) at baseline: no fair comparison
    const gain = r.stars - before;
    if (gain > 0) rows.push({ r, gain, category: entries[i].category });
  });
  rows.sort((a, b) => b.gain - a.gain);
  return rows.length ? { since: base.date, rows: rows.slice(0, RISING_COUNT) } : null;
}

function saveHistory(history, results, today) {
  const stars = {};
  for (const r of results) if (!r.error) stars[r.fullName.toLowerCase()] = r.stars;
  const sorted = Object.fromEntries(Object.entries(stars).sort(([a], [b]) => a.localeCompare(b)));
  const snapshots = history.snapshots.filter((s) => s.date !== today && daysBetween(s.date, today) <= KEEP_DAYS);
  snapshots.push({ date: today, stars: sorted });
  const out = {
    note: 'Star counts written by scripts/generate.mjs, one snapshot per run date. Used for the Rising section. Do not edit by hand.',
    snapshots,
  };
  writeFileSync(STARS_PATH, JSON.stringify(out, null, 2) + '\n');
}

function render(categories, results, entries, rising) {
  const byCat = new Map(categories.map((c) => [c, []]));
  const dropped = [];
  results.forEach((r, i) => {
    if (r.error) return dropped.push(`${r.slug} — ${r.error}`);
    if (r.archived) return dropped.push(`${r.slug} — archived`);
    const cat = entries[i].category;
    (byCat.get(cat) || byCat.set(cat, []).get(cat)).push(r);
  });

  let total = 0;
  const usedCats = categories.filter((c) => (byCat.get(c) || []).length);
  const toc = [];
  const body = [];

  if (rising) {
    toc.push(`- [${RISING_TITLE}](#${anchor(RISING_TITLE)})`);
    body.push('', `### ${RISING_TITLE}`, '', `_Most stars gained since ${rising.since}. Projects added after that date are not included yet._`, '');
    rising.rows.forEach(({ r, gain, category }, i) => {
      body.push(`${i + 1}. **[${r.fullName}](${r.url})** \`+${fmtStars(gain)}\` · now ⭐ ${fmtStars(r.stars)} · ${category}`);
    });
  }

  for (const cat of usedCats) {
    const items = byCat.get(cat).sort((a, b) => b.stars - a.stars);
    total += items.length;
    toc.push(`- [${cat}](#${anchor(cat)}) <sub>·&nbsp;${items.length}</sub>`);
    body.push('', `### ${cat}`, '');
    if (CATEGORY_BLURB[cat]) body.push(`_${CATEGORY_BLURB[cat]}_`, '');
    for (const r of items) {
      const desc = r.description || '_no description_';
      const lang = r.language ? ` · ${r.language}` : '';
      body.push(`- **[${r.fullName}](${r.url})** \`⭐ ${fmtStars(r.stars)}${lang}\` — ${desc}`);
    }
  }

  const header = [
    `> **${total} projects** · **${usedCats.length} categories** · ranked by GitHub stars · auto-refreshed **${today}**`,
    '',
    '**Contents**',
    '',
    ...toc,
  ];

  return { block: [...header, ...body].join('\n'), total, cats: usedCats.length, dropped };
}

// --- main ---
const data = JSON.parse(readFileSync(join(ROOT, 'data/entries.json'), 'utf8'));
const entries = data.entries;
const categories = data.categories;
const token = ghToken();
if (!token) console.warn('⚠  No GitHub token (gh/GITHUB_TOKEN); running anonymous + rate-limited.');

console.log(`Fetching ${entries.length} repos…`);
const results = await pool(entries, CONCURRENCY, (e) => fetchRepo(e.repo, token, 'agentic-ai-index-generator'));

// A 404 means the repo is gone, so it is pruned. Any other error (rate limit,
// 401, 5xx, network) says nothing about the repo, so stop before writing a
// partial README or a partial star snapshot.
const failed = results.filter((r) => r.error && !r.error.startsWith('404'));
if (failed.length) {
  console.error(`✖ ${failed.length} repos could not be fetched (${failed[0].slug}: ${failed[0].error}); aborting to avoid a partial list.`);
  process.exit(2);
}

const today = new Date().toISOString().slice(0, 10);
const history = loadHistory();
const rising = computeRising(history, results, entries, today);
if (!rising) console.log(`  No Rising section this run: no snapshot in data/stars.json is ${RISING_DAYS}+ days old, or nothing gained stars.`);
const { block, total, cats, dropped } = render(categories, results, entries, rising);

const readme = readFileSync(README_PATH, 'utf8');
if (!readme.includes(START) || !readme.includes(END)) {
  console.error(`✖ README.md is missing the ${START} / ${END} markers.`);
  process.exit(1);
}
const next = readme.replace(
  new RegExp(`${START}[\\s\\S]*${END}`),
  `${START}\n\n${block}\n\n${END}`
);

if (process.argv.includes('--check')) {
  if (next !== readme) {
    console.error('✖ README.md is out of date. Run: node scripts/generate.mjs');
    process.exit(1);
  }
  console.log('✓ README.md is up to date.');
  process.exit(0);
}

writeFileSync(README_PATH, next);
if (process.argv.includes('--save-history')) saveHistory(history, results, today);
console.log(`✓ Rendered ${total} entries across ${cats} categories.`);
if (dropped.length) console.log(`  Pruned ${dropped.length}:\n   - ${dropped.join('\n   - ')}`);
