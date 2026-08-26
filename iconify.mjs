#!/usr/bin/env node
/**
 * iconify — hybrid icon search for agents (Iconify catalog, ~200 collections / ~200k icons)
 *
 * USAGE (two steps: search lists names, --svg fetches one icon's markup)
 *   iconify -s "arrow pointing up"          search, top 10 names (no SVG)
 *   iconify -s "github" -n 3                limit results
 *   iconify -s "home" --collection lucide   filter to collection prefix(es) (comma list ok)
 *   iconify -s "home" --json                structured output (icon, collection, score)
 *   iconify lucide:house --svg              print that icon's SVG (several ids ok)
 *   iconify index [--force]                 build/rebuild the local index (required once)
 *
 * HOW IT WORKS
 *   Hybrid search: semantic leg (OpenAI text-embedding-3-small, dim 256, via the shush
 *   proxy at http://127.0.0.1:8765/openai — override with ICONIFY_PROXY) fused with a
 *   lexical leg (exact > prefix > substring > token overlap on icon names + aliases)
 *   using Reciprocal Rank Fusion, plus a small popularity boost for major sets.
 *   Proxy down → degrades to lexical-only with a stderr warning.
 *
 * INDEX DATA (regenerable, NOT in the vault): %LOCALAPPDATA%\iconify-cli\
 *   manifest.json   per-collection metadata + visible icon names + aliases
 *   names.json      unique normalized names (embedding row order) + name→icons map
 *   embeddings.bin  Float32Array rows, normalized at build time (search = dot product)
 *
 * Zero npm deps: node builtins + fetch only.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

const API = 'https://api.iconify.design';
// Embeddings endpoint: OPENAI_API_KEY → api.openai.com directly; otherwise a local
// key-injecting proxy (ICONIFY_PROXY, default shush at 127.0.0.1:8765).
const OPENAI_KEY = process.env.OPENAI_API_KEY;
const PROXY = process.env.ICONIFY_PROXY || 'http://127.0.0.1:8765';
const EMBED_URL = OPENAI_KEY ? 'https://api.openai.com/v1/embeddings' : `${PROXY}/openai/v1/embeddings`;
const MODEL = 'text-embedding-3-small';
const DIM = 256;
const DATA_DIR = join(process.env.LOCALAPPDATA || join(process.env.HOME || '.', '.cache'), 'iconify-cli');
const POPULAR = new Set(['lucide', 'tabler', 'material-symbols', 'mdi', 'heroicons', 'ph', 'simple-icons']);

// ---------- helpers ----------

const normalize = (name) => name.replace(/[-_]+/g, ' ').trim().toLowerCase();

async function fetchJson(url, opts, retries = 3) {
  let lastErr;
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, opts);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
      if (i < retries - 1) await new Promise((r) => setTimeout(r, 500 * (i + 1)));
    }
  }
  throw lastErr;
}

async function embed(texts) {
  const body = JSON.stringify({ model: MODEL, dimensions: DIM, input: texts });
  const json = await fetchJson(EMBED_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${OPENAI_KEY || 'placeholder'}` },
    body,
  }, 2);
  // sort by index to be safe
  const rows = json.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
  // normalize vectors
  for (const v of rows) {
    let n = 0;
    for (const x of v) n += x * x;
    n = Math.sqrt(n) || 1;
    for (let i = 0; i < v.length; i++) v[i] /= n;
  }
  return rows;
}

// ---------- index ----------

async function buildIndex(force) {
  if (!force && existsSync(join(DATA_DIR, 'embeddings.bin'))) {
    console.error('Index already exists. Use `iconify index --force` to rebuild.');
    process.exit(1);
  }
  mkdirSync(DATA_DIR, { recursive: true });

  console.error('Fetching collection list...');
  const collections = await fetchJson(`${API}/collections`);
  const prefixes = Object.keys(collections);
  console.error(`${prefixes.length} collections. Fetching icon lists (concurrency 8)...`);

  const manifest = {}; // prefix -> {name, category, icons: [...], aliases: {alias: target}}
  let done = 0, failed = [];
  const queue = [...prefixes];
  async function worker() {
    while (queue.length) {
      const prefix = queue.shift();
      try {
        const col = await fetchJson(`${API}/collection?prefix=${prefix}`);
        const meta = collections[prefix];
        const icons = [];
        if (Array.isArray(col.uncategorized)) icons.push(...col.uncategorized);
        if (col.categories) for (const list of Object.values(col.categories)) icons.push(...list);
        const hidden = new Set(col.hidden || []);
        const visible = [...new Set(icons)].filter((n) => !hidden.has(n));
        const visibleSet = new Set(visible);
        const aliases = {};
        if (col.aliases) {
          for (const [alias, target] of Object.entries(col.aliases)) {
            if (!hidden.has(alias) && visibleSet.has(target)) aliases[alias] = target;
          }
        }
        manifest[prefix] = {
          name: meta?.name || prefix,
          category: meta?.category || '',
          icons: visible,
          aliases,
        };
      } catch (e) {
        failed.push(prefix);
      }
      done++;
      if (done % 25 === 0) console.error(`  ${done}/${prefixes.length}`);
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));
  if (failed.length) console.error(`Failed collections (skipped): ${failed.join(', ')}`);

  // dedupe normalized names -> icons
  const nameToIcons = Object.create(null); // normalized name -> ["prefix:icon", ...] (null proto: icon names like "constructor" exist)
  let totalIcons = 0;
  for (const [prefix, col] of Object.entries(manifest)) {
    for (const icon of col.icons) {
      totalIcons++;
      const key = normalize(icon);
      (nameToIcons[key] ||= []).push(`${prefix}:${icon}`);
    }
  }
  const uniqueNames = Object.keys(nameToIcons);
  console.error(`${totalIcons} icons, ${uniqueNames.length} unique names. Embedding in batches of 1000...`);

  const vectors = new Float32Array(uniqueNames.length * DIM);
  for (let i = 0; i < uniqueNames.length; i += 1000) {
    const batch = uniqueNames.slice(i, i + 1000);
    const rows = await embed(batch);
    for (let j = 0; j < rows.length; j++) vectors.set(rows[j], (i + j) * DIM);
    console.error(`  embedded ${Math.min(i + 1000, uniqueNames.length)}/${uniqueNames.length}`);
  }

  // atomic writes: tmp + rename
  const writes = [
    ['manifest.json', JSON.stringify({ built: new Date().toISOString(), collections: manifest })],
    ['names.json', JSON.stringify({ names: uniqueNames, nameToIcons })],
    ['embeddings.bin', Buffer.from(vectors.buffer)],
  ];
  for (const [file, data] of writes) {
    const tmp = join(DATA_DIR, file + '.tmp');
    writeFileSync(tmp, data);
    const dest = join(DATA_DIR, file);
    if (existsSync(dest)) rmSync(dest);
    renameSync(tmp, dest);
  }
  const bytes = vectors.byteLength;
  console.error(`Done. ${Object.keys(manifest).length} collections, ${totalIcons} icons, ${uniqueNames.length} unique names, embeddings ${(bytes / 1e6).toFixed(1)} MB → ${DATA_DIR}`);
}

// ---------- search ----------

function loadIndex() {
  const need = ['manifest.json', 'names.json', 'embeddings.bin'];
  for (const f of need) {
    if (!existsSync(join(DATA_DIR, f))) {
      console.error(`Index missing (${f}). Run: iconify index`);
      process.exit(1);
    }
  }
  const manifest = JSON.parse(readFileSync(join(DATA_DIR, 'manifest.json'), 'utf8'));
  const namesData = JSON.parse(readFileSync(join(DATA_DIR, 'names.json'), 'utf8'));
  const buf = readFileSync(join(DATA_DIR, 'embeddings.bin'));
  const vectors = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  return { manifest, ...namesData, vectors };
}

function lexicalScore(name, queryNorm, queryTokens) {
  const n = normalize(name);
  if (n === queryNorm) return 1000;
  if (n.startsWith(queryNorm)) return 500;
  if (n.includes(queryNorm)) return 250;
  const tokens = n.split(' ');
  let overlap = 0;
  for (const qt of queryTokens) {
    if (tokens.includes(qt)) overlap += 2;
    else if (qt.length >= 3 && tokens.some((t) => t.length >= 3 && (t.startsWith(qt) || qt.startsWith(t)))) overlap += 1;
  }
  if (overlap === 0) return 0;
  return overlap * 10 - tokens.length; // prefer shorter names with same overlap
}

async function search(query, opts) {
  const idx = loadIndex();
  const collFilter = opts.collections ? new Set(opts.collections) : null;
  const inFilter = (id) => !collFilter || collFilter.has(id.split(':')[0]);

  // --- lexical leg: over all icon names + aliases ---
  const STOP = new Set(['a', 'an', 'the', 'of', 'in', 'on', 'for', 'with', 'to', 'and', 'or', 'is']);
  const queryNorm = normalize(query);
  const queryTokens = queryNorm.split(' ').filter((t) => t && !STOP.has(t));
  const lexScores = new Map(); // "prefix:icon" -> score
  for (const [prefix, col] of Object.entries(idx.manifest.collections)) {
    if (collFilter && !collFilter.has(prefix)) continue;
    for (const icon of col.icons) {
      const s = lexicalScore(icon, queryNorm, queryTokens);
      if (s > 0) {
        const id = `${prefix}:${icon}`;
        if (s > (lexScores.get(id) || 0)) lexScores.set(id, s);
      }
    }
    for (const [alias, target] of Object.entries(col.aliases || {})) {
      const s = lexicalScore(alias, queryNorm, queryTokens);
      if (s > 0) {
        const id = `${prefix}:${target}`;
        if (s > (lexScores.get(id) || 0)) lexScores.set(id, s);
      }
    }
  }
  const lexRanked = [...lexScores.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);

  // --- vector leg ---
  let vecRanked = [];
  try {
    const [qv] = await embed([query]);
    const { vectors, names } = idx;
    const scored = new Array(names.length);
    for (let i = 0; i < names.length; i++) {
      let dot = 0;
      const off = i * DIM;
      for (let d = 0; d < DIM; d++) dot += vectors[off + d] * qv[d];
      scored[i] = [i, dot];
    }
    scored.sort((a, b) => b[1] - a[1]);
    // expand top names to icons
    for (const [i] of scored.slice(0, 200)) {
      for (const id of idx.nameToIcons[names[i]]) {
        if (inFilter(id)) vecRanked.push(id);
      }
    }
  } catch (e) {
    console.error(`warning: embedding call failed (${e.message}) — lexical-only results`);
  }

  // --- fusion: RRF + popularity boost ---
  const K = 60;
  const fused = new Map();
  const addLeg = (ranked, weight = 1) => {
    ranked.forEach((id, rank) => {
      fused.set(id, (fused.get(id) || 0) + weight / (K + rank + 1));
    });
  };
  addLeg(lexRanked.slice(0, 500));
  addLeg(vecRanked.slice(0, 500));
  for (const [id, score] of fused) {
    if (POPULAR.has(id.split(':')[0])) fused.set(id, score * 1.15);
  }
  const results = [...fused.entries()].sort((a, b) => b[1] - a[1]).slice(0, opts.count);

  // --- output (names only; fetch markup with `iconify <prefix:name> --svg`) ---
  const rows = results.map(([id, score]) => ({
    icon: id,
    collection: idx.manifest.collections[id.split(':')[0]]?.name || id.split(':')[0],
    score: Math.round(score * 1000) / 1000,
  }));
  if (opts.json) {
    console.log(JSON.stringify(rows, null, 2));
  } else {
    for (const r of rows) console.log(`${r.icon.padEnd(40)} ${r.collection.padEnd(24)} ${r.score}`);
    if (!rows.length) console.log('No results.');
  }
}

async function fetchSvgs(ids, json) {
  const out = [];
  for (const id of ids) {
    if (!/^[\w-]+:[\w-]+$/.test(id)) {
      console.error(`invalid icon id: ${id} (expected prefix:name)`);
      process.exitCode = 1;
      continue;
    }
    const [prefix, name] = id.split(/:(.+)/);
    const res = await fetch(`${API}/${prefix}/${name}.svg`);
    const body = res.ok ? await res.text() : null;
    if (!body || body === '404') {
      console.error(`not found: ${id}`);
      process.exitCode = 1;
      continue;
    }
    out.push({ icon: id, svg: body });
  }
  if (json) console.log(JSON.stringify(out, null, 2));
  else for (const r of out) console.log(out.length > 1 ? `${r.icon}\n${r.svg}` : r.svg);
}

// ---------- CLI ----------

function parseArgs(argv) {
  const opts = { count: 10, json: false, svg: false, collections: null, query: null, cmd: null, force: false, positionals: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === 'index') opts.cmd = 'index';
    else if (a === '--force') opts.force = true;
    else if (a === '-s' || a === '--search') opts.query = argv[++i];
    else if (a === '-n' || a === '--count') opts.count = parseInt(argv[++i], 10) || 10;
    else if (a === '--json') opts.json = true;
    else if (a === '--svg') opts.svg = true;
    else if (a === '--collection') opts.collections = argv[++i].split(',').map((s) => s.trim());
    else if (a === '-h' || a === '--help') { opts.cmd = 'help'; }
    else if (!a.startsWith('-') && opts.cmd !== 'index') opts.positionals.push(a);
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
if (opts.cmd === 'index') {
  await buildIndex(opts.force);
} else if (opts.svg && opts.positionals.length) {
  await fetchSvgs(opts.positionals, opts.json);
} else if (opts.query || opts.positionals.length === 1) {
  await search(opts.query || opts.positionals[0], opts);
} else {
  console.log(`iconify — hybrid icon search (two steps: search names, then fetch one SVG)
  iconify -s "arrow pointing up" [-n 10] [--json] [--collection lucide,tabler]
  iconify lucide:house --svg     print that icon's SVG markup (several ids ok)
  iconify index [--force]        build/rebuild local index (%LOCALAPPDATA%\\iconify-cli)`);
  process.exit(opts.cmd === 'help' ? 0 : 1);
}
