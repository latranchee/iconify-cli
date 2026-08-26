# iconify-cli

Hybrid icon search for AI agents and humans, over the full [Iconify](https://iconify.design) catalog (~236 collections, ~330k icons). Search fuses semantic matching (OpenAI embeddings) with lexical name matching, so both `iconify -s "github"` and `iconify -s "building where a family lives"` return the right icons.

Built for agent workflows: output is deliberately token-light. Search returns ranked names only; a second command fetches the SVG markup of the icon you picked.

```
$ iconify -s "arrow pointing up" -n 3
tabler:arrow-up                          Tabler Icons             0.027
mdi:arrow-up                             Material Design Icons    0.026
lucide:arrow-up                          Lucide                   0.025

$ iconify lucide:arrow-up --svg
<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24">...</svg>
```

## Install

Single file, zero npm dependencies — Node 18+ (uses built-in `fetch`).

```sh
git clone https://github.com/latranchee/iconify-cli
# put it on PATH however you like, e.g. an alias or a shim:
#   Windows shim (.cmd on PATH):  @node "C:\path\to\iconify-cli\iconify.mjs" %*
#   Unix:  alias iconify='node /path/to/iconify-cli/iconify.mjs'
```

Then build the local index once (a few minutes, one-time embedding cost well under $0.05):

```sh
OPENAI_API_KEY=sk-... iconify index
```

Index data lands in `%LOCALAPPDATA%\iconify-cli` (Windows) or `~/.cache/iconify-cli`: collection manifest, unique name list, and a flat `Float32Array` of 256-dim normalized embeddings (~200 MB). Search brute-forces a dot product over it in well under a second.

## Usage

```
iconify -s "query"                       search, top 10 ranked names
iconify -s "query" -n 25                 more results
iconify -s "home" --collection lucide,tabler   restrict to collection prefixes
iconify -s "home" --json                 [{icon, collection, score}]
iconify lucide:house --svg               print that icon's SVG (several ids ok)
iconify lucide:house --svg --json        [{icon, svg}]
iconify index [--force]                  build/rebuild the index
```

## How ranking works

- **Semantic leg**: the query is embedded with `text-embedding-3-small` (256 dims) and dot-producted against every unique icon name in the catalog.
- **Lexical leg**: exact name match ≫ prefix ≫ substring ≫ token overlap, over names and aliases, with stopwords dropped.
- The two ranked lists merge with Reciprocal Rank Fusion, plus a small popularity boost for major sets (lucide, tabler, material-symbols, mdi, heroicons, ph, simple-icons) so niche duplicates don't crowd the top.
- If the embedding call fails (no key, endpoint down), search degrades to lexical-only with a warning instead of erroring.

## Embeddings endpoint

Semantic search needs an OpenAI embeddings key, two ways:

**Plain env var** — `OPENAI_API_KEY` set → the CLI calls `api.openai.com` directly:

```sh
OPENAI_API_KEY=sk-... iconify index
```

**[shush](https://github.com/latranchee/shush) proxy (recommended on Windows)** — the CLI never holds the key. Store the key once, start the proxy, and iconify's default endpoint (`http://127.0.0.1:8765/openai/v1/embeddings`, shush's built-in `openai` provider) just works:

```powershell
shush set openai_api_key     # secure prompt, stored in Windows Credential Manager
shush proxy start            # localhost:8765, injects the key upstream
iconify index                # no key in env, no key in the process
```

Override the proxy base with `ICONIFY_PROXY` if yours runs elsewhere. If neither is available, search degrades to lexical-only name matching with a warning — still useful, just no concept queries.

SVGs are fetched from the public Iconify API (`api.iconify.design`), which needs no key.

## Agent skill

`.agents/skills/iconify-search/SKILL.md` teaches an AI agent the two-step flow (search names first, fetch only the chosen SVG — deliberately token-light). Copy or symlink it into your agent's skills directory, e.g. `~/.claude/skills/iconify-search/` for Claude Code.

## License

MIT
