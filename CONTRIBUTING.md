# Contributing

Thanks for helping keep the **Agentic AI Index** the most current map of the ecosystem.

## The one rule: don't edit `README.md` by hand

The project list in `README.md` (everything between the `AUTOGEN` markers) is **generated**.
If you edit it directly, the next refresh will overwrite you. Instead, edit the seed.

## Add or move a project

1. Open [`data/entries.json`](data/entries.json).
2. Add one object to the `entries` array (keep it grouped with its category, alphabetical-ish):

   ```jsonc
   { "repo": "owner/name", "category": "Coding Agents" }
   ```

   - `repo` — the GitHub `owner/name`. Renames are followed automatically; don't worry about
     the exact casing.
   - `category` — must be one of the values in the `categories` array at the top of the file.
3. (Optional but appreciated) regenerate locally so your PR shows the rendered result:

   ```bash
   node scripts/generate.mjs        # Node 18+, uses your `gh` login or $GITHUB_TOKEN
   ```

   If you can't run it, that's fine. The scheduled job will. Do not commit `data/stars.json`:
   only the refresh workflow writes it, and CI fails a PR that changes it.
4. Open the PR. CI validates `data/entries.json` (valid slugs, known categories, no duplicates),
   and checks that every project you add has at least 1,000 GitHub stars and is not archived.
   The README itself is regenerated automatically when your entry lands on `main`, and again by
   the weekly refresh — so you don't have to get the rendered output perfect.

## Inclusion criteria

- **Open-source or source-available**, and **self-hostable / runnable by the user.**
- **About building, running, orchestrating, observing, securing, or extending AI agents.**
- **Alive** — archived repos are pruned automatically; please don't add them.
- **At least 1,000 GitHub stars.** CI fails a PR that adds a project with fewer. A maintainer
  can still merge a smaller project when it is clearly useful, so say why in the PR.
- **Tools only.** Courses, tutorials, awesome-lists and low-effort clones
  are not listed.

## How new projects are found

On the 1st of each month, the `discover` workflow searches GitHub for agent projects with more
than 3,000 stars that are not listed yet. It writes them to `data/candidates.json` and opens an
issue labeled `triage`, assigned to the maintainer. The issue also lists any listed project that
was archived or deleted.

To process the issue:

1. Add the projects that belong to `data/entries.json`, with a category.
2. Add the ones that do not belong to `data/dismissed.json`. The workflow skips dismissed
   projects, so they stop showing up in later issues.
3. Remove archived or deleted projects from `data/entries.json`.

The workflow hides likely noise (courses, lists, tutorials) in a collapsed section of the issue.
Those projects are still in `data/candidates.json`, with the reason they were hidden.

## Categories

If a project spans several categories, pick the one that best matches its *primary* job. Proposing
a **new** category? Open an issue first — categories are deliberately few so the map stays legible.

## Removing a project

Open a PR deleting its line from `data/entries.json`, with a one-line reason (dead, renamed to
something already listed, out of scope, etc.).

---

By contributing you agree to release your contribution under [CC0-1.0](LICENSE) (public domain).
