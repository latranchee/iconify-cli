---
name: iconify-search
description: Find icons for any UI, page, or artifact with the iconify CLI — hybrid semantic + lexical search over the full Iconify catalog (~330k icons). Use when needing an icon, choosing between icon sets, or fetching SVG markup for a named icon.
---

# iconify-search

`iconify` searches the entire Iconify catalog by concept or name and returns ready-to-paste SVG. Use it instead of guessing icon names or browsing iconify.design.

## Two-step flow (keeps your context small)

**Step 1 — search.** Returns ranked names only, one line each:

```
iconify -s "arrow pointing up" -n 5
iconify -s "shopping cart" --collection lucide,tabler
iconify -s "home" --json          # [{icon, collection, score}]
```

Concept queries work ("building where a family lives" → building/home icons). Exact names rank first when they exist. Describe the icon itself ("house"), not a scene containing it ("picture of a house") — the latter matches picture icons.

**Step 2 — fetch only the icon you picked:**

```
iconify lucide:arrow-up --svg               # prints the <svg> markup
iconify lucide:house tabler:home --svg      # several ids, labeled
iconify lucide:house --svg --json           # [{icon, svg}]
```

Paste the SVG inline; adjust `width`/`height`/`fill` (`currentColor` is preserved by most sets). Unknown id → `not found`, exit 1.

## Never do

- Do not run search without `-n` limits beyond what you need; default 10 is usually right.
- Do not fetch SVGs for icons you have not chosen — that is what step 1 is for.
- Do not hand-write icon SVG paths when the catalog has the icon.

## Index and degradation

- `Index missing` error → run `iconify index` once (a few minutes; needs an embeddings key, see README).
- `warning: embedding call failed` on stderr → semantic leg is down (no key/proxy); lexical results still print and are usable. Fix per README (set `OPENAI_API_KEY`, or start the shush proxy).
- Refresh occasionally for new collections: `iconify index --force`.
