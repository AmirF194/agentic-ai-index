#!/usr/bin/env node
/**
 * Validate data/entries.json and data/dismissed.json. Run by .github/workflows/lint.yml.
 *
 *   node scripts/check-entries.mjs                  # format checks only
 *   node scripts/check-entries.mjs --base old.json  # also check repos added since old.json
 *
 * Format checks: valid owner/name slugs, known categories, no duplicates, and no
 * repo both listed and dismissed.
 *
 * With --base, every repo that is in entries.json but not in the base file must
 * exist, must not be archived, and must have at least MIN_STARS stars. A
 * maintainer can still merge a PR that fails the star check, when the project is
 * clearly useful. It also looks up every listed repo, so two slugs that lead to
 * the same repo (an old name and a new name) are reported as a duplicate.
 *
 * Problems are printed as GitHub annotations so they show on the PR.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ghToken, fetchRepo, pool } from './github.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MIN_STARS = 1000;
const SLUG = /^[^/\s]+\/[^/\s]+$/;

const problems = [];
const problem = (file, msg) => problems.push({ file, msg });
// Workflow commands end at a newline, so escape it (and %) in anything a PR controls.
const escapeCommand = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

const data = JSON.parse(readFileSync(join(ROOT, 'data/entries.json'), 'utf8'));
const cats = new Set(data.categories);
const seen = new Set();
for (const e of data.entries) {
  if (!SLUG.test(e.repo)) problem('data/entries.json', `Bad repo slug: ${e.repo}`);
  if (!cats.has(e.category)) problem('data/entries.json', `Unknown category for ${e.repo}: ${e.category}`);
  const key = e.repo.toLowerCase();
  if (seen.has(key)) problem('data/entries.json', `Duplicate repo: ${e.repo}`);
  seen.add(key);
}
console.log(`${data.entries.length} entries checked.`);

const dismissedPath = join(ROOT, 'data/dismissed.json');
if (existsSync(dismissedPath)) {
  const d = JSON.parse(readFileSync(dismissedPath, 'utf8'));
  if (!Array.isArray(d.repos)) problem('data/dismissed.json', '"repos" must be an array of owner/name strings.');
  else {
    for (const r of d.repos) {
      if (typeof r !== 'string' || !SLUG.test(r)) problem('data/dismissed.json', `Bad repo slug: ${r}`);
      else if (seen.has(r.toLowerCase())) problem('data/dismissed.json', `${r} is both listed and dismissed. Remove it from one of the two files.`);
    }
    console.log(`${d.repos.length} dismissed repos checked.`);
  }
}

const baseArg = process.argv.indexOf('--base');
if (baseArg >= 0) {
  const basePath = process.argv[baseArg + 1];
  const base = JSON.parse(readFileSync(basePath, 'utf8'));
  const before = new Set(base.entries.map((e) => e.repo.toLowerCase()));
  const added = new Set(
    data.entries.filter((e) => !before.has(e.repo.toLowerCase()) && SLUG.test(e.repo)).map((e) => e.repo.toLowerCase())
  );
  console.log(`${added.size} new entries. Looking up all ${data.entries.length} listed repos on GitHub.`);
  const token = ghToken();
  const valid = data.entries.filter((e) => SLUG.test(e.repo));
  const results = await pool(valid, 8, (e) => fetchRepo(e.repo, token, 'agentic-ai-index-lint'));

  // Two slugs that resolve to the same repo (for example an old and a new name).
  const byName = new Map();
  for (const r of results) {
    if (!r.fullName) continue;
    const key = r.fullName.toLowerCase();
    byName.set(key, [...(byName.get(key) || []), r.slug]);
  }
  for (const [name, slugs] of byName) {
    if (slugs.length > 1) problem('data/entries.json', `${slugs.join(' and ')} are the same repo (${name}). Keep one.`);
  }

  for (const r of results) {
    if (!added.has(r.slug.toLowerCase())) continue; // repos already listed are not held to the new rules
    if (r.error && !r.error.startsWith('404')) {
      // Not the contributor's fault: warn and let a maintainer check by hand.
      console.log(`::warning file=data/entries.json::${escapeCommand(`Could not check ${r.slug} (${r.error}). A maintainer should check its stars by hand.`)}`);
    } else if (r.error) {
      problem('data/entries.json', `${r.slug} was not found on GitHub (${r.error}).`);
    } else if (r.archived) {
      problem('data/entries.json', `${r.slug} is archived. Archived repos are not listed.`);
    } else if (r.stars < MIN_STARS) {
      problem(
        'data/entries.json',
        `${r.slug} has ${r.stars} stars. New entries need at least ${MIN_STARS.toLocaleString('en-US')} (see CONTRIBUTING.md). A maintainer can still merge it if the project is clearly useful.`
      );
    } else {
      console.log(`  ok: ${r.fullName} (${r.stars} stars)`);
    }
  }
}

for (const p of problems) console.log(`::error file=${p.file}::${escapeCommand(p.msg)}`);
if (problems.length) {
  console.error(`✖ ${problems.length} problem(s).`);
  process.exit(1);
}
console.log('✓ All checks passed.');
