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
 * exist, must not be archived, must not be a repo already listed under another
 * name, and must have at least MIN_STARS stars. A maintainer can still merge a
 * PR that fails the star check, when the project is clearly useful. A repo that
 * was listed at the last refresh (its current name is in the newest snapshot in
 * data/stars.json) counts as a slug update, so it skips the star check.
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
  const base = JSON.parse(readFileSync(process.argv[baseArg + 1], 'utf8'));
  const before = new Set(base.entries.map((e) => e.repo.toLowerCase()));
  const valid = data.entries.filter((e) => SLUG.test(e.repo));
  const added = valid.filter((e) => !before.has(e.repo.toLowerCase()));
  const kept = valid.filter((e) => before.has(e.repo.toLowerCase()));

  // Current names of the repos listed at the last refresh, from the newest star
  // snapshot. Using them saves looking up every listed repo on every PR.
  const starsPath = join(ROOT, 'data/stars.json');
  const snapshots = existsSync(starsPath) ? JSON.parse(readFileSync(starsPath, 'utf8')).snapshots || [] : [];
  const known = new Set(Object.keys((snapshots[snapshots.length - 1] || {}).stars || {}));
  // Listed repos whose slug is not a current name (renamed upstream, or added
  // since the last refresh) are looked up, so duplicates under an old name are caught.
  const unknownKept = kept.filter((e) => !known.has(e.repo.toLowerCase()));
  console.log(`${added.length} new entries; looking up those and ${unknownKept.length} listed repos not in data/stars.json.`);

  const token = ghToken();
  const lookup = (e) => fetchRepo(e.repo, token, 'agentic-ai-index-lint');
  const [addedResults, keptResults] = await Promise.all([pool(added, 8, lookup), pool(unknownKept, 8, lookup)]);

  const keptNames = new Map(); // current name (lowercase) -> slug in entries.json
  for (const e of kept) if (known.has(e.repo.toLowerCase())) keptNames.set(e.repo.toLowerCase(), e.repo);
  for (const r of keptResults) {
    if (r.fullName) keptNames.set(r.fullName.toLowerCase(), r.slug);
    else if (!r.gone) console.log(`::warning file=data/entries.json::${escapeCommand(`Could not look up ${r.slug} (${r.error}), so the duplicate check may be incomplete.`)}`);
  }

  const addedNames = new Map();
  for (const r of addedResults) {
    if (r.error && !r.gone) {
      // Not the contributor's fault: warn and let a maintainer check by hand.
      console.log(`::warning file=data/entries.json::${escapeCommand(`Could not check ${r.slug} (${r.error}). A maintainer should check it by hand.`)}`);
      continue;
    }
    if (r.gone) {
      problem('data/entries.json', `${r.slug} was not found on GitHub or is blocked (${r.error}).`);
      continue;
    }
    const name = r.fullName.toLowerCase();
    if (keptNames.has(name)) {
      problem('data/entries.json', `${r.slug} is the same repo as ${keptNames.get(name)} (${r.fullName}). Keep one.`);
    } else if (addedNames.has(name)) {
      problem('data/entries.json', `${r.slug} and ${addedNames.get(name)} are the same repo (${r.fullName}). Keep one.`);
    } else if (r.archived) {
      problem('data/entries.json', `${r.slug} is archived. Archived repos are not listed.`);
    } else if (known.has(name)) {
      // Listed at the last refresh under another slug: this is a slug update, not a new project.
      console.log(`  ok: ${r.fullName} was already listed (slug update)`);
    } else if (r.stars < MIN_STARS) {
      problem(
        'data/entries.json',
        `${r.slug} has ${r.stars} stars. New entries need at least ${MIN_STARS.toLocaleString('en-US')} (see CONTRIBUTING.md). A maintainer can still merge it if the project is clearly useful.`
      );
    } else {
      console.log(`  ok: ${r.fullName} (${r.stars} stars)`);
    }
    addedNames.set(name, r.slug);
  }
}

for (const p of problems) console.log(`::error file=${p.file}::${escapeCommand(p.msg)}`);
if (problems.length) {
  console.error(`✖ ${problems.length} problem(s).`);
  process.exit(1);
}
console.log('✓ All checks passed.');
