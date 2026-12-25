// One-time job: asks an LLM to write the default commentary library, then writes
// server/src/ai/library.json and library.meta.json. Run once and commit the result; at
// match time every ball looks its line up here, so no AI call is made per ball.
//
//   node --env-file=.env scripts/generate-library-ai.mjs             # all keys (resumable)
//   node --env-file=.env scripts/generate-library-ai.mjs --try 1     # a 1-request trial, writes nothing
//
// Provider: Gemini (GEMINI_API_KEY, GEMINI_MODEL), on its own quota, so the live Groq
// models are untouched. Each key is batterId:bowlerId:outcome: 110 batter-bowler pairs x
// 16 outcomes = 1,760 keys. One request covers 2 pairs (32 keys x 3 lines), so a run is
// about 55 requests. Every line must pass validLibraryLine (only that key's two names, no
// digits, no number words except the outcome's own). Keys that keep failing are left out;
// the runtime then uses a template line for them, labelled "template".
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validLibraryLine } from '../server/src/ai/validator.js';
import { TEMPLATE_KINDS } from '../server/src/ai/templates.js';
import { FALCONS, CHARGERS, playerNameMap } from '../server/src/sim/roster.js';

const MODEL = process.env.LIBRARY_MODEL || process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite';
const PAIRS_PER_REQUEST = 2;
const LINES_PER_KEY = 3;
const PACE_MS = Number(process.env.LIBRARY_PACE_MS ?? 5000);
const MAX_PASSES = 3;
const trialIdx = process.argv.indexOf('--try');
const TRIAL = trialIdx > 0 ? Number(process.argv[trialIdx + 1] ?? 1) : 0;
if (!process.env.GEMINI_API_KEY) {
  console.error('GEMINI_API_KEY is not set');
  process.exit(2);
}

// What each outcome means, so the model cannot get the cricket wrong.
const OUTCOME = {
  dot: 'dot ball: no run scored',
  single: 'a single: the batters run one',
  two: 'the batters run two',
  three: 'the batters run three (all run, not a boundary)',
  four: 'a four: the ball reaches the boundary along the ground',
  six: 'a six: the ball clears the boundary in the air',
  bowled: 'out bowled: the ball hits the stumps',
  caught: 'out caught by a fielder or the keeper',
  lbw: 'out lbw: the ball hits the pad in line with the stumps',
  stumped: 'out stumped by the keeper, the batter is out of the crease',
  hitwicket: 'out hit wicket: the batter knocks his own stumps',
  runout: 'the batter facing is run out, short of the crease',
  wide: 'a wide: an extra for the batting side (not the batter), the ball must be bowled again; do not count runs',
  noball: 'a no ball: an extra for the batting side (not the batter), the ball must be bowled again; do not count runs',
  bye: 'byes: the ball misses bat and keeper and the batters run; an extra credited to nobody',
  legbye: 'leg byes: the ball comes off the pad and the batters run; an extra credited to nobody',
};

const names = playerNameMap();
const pairs = [
  ...FALCONS.players.flatMap((b) => CHARGERS.bowlers.map((w) => [b, w])),
  ...CHARGERS.players.flatMap((b) => FALCONS.bowlers.map((w) => [b, w])),
];
const allKeys = pairs.flatMap(([b, w]) => TEMPLATE_KINDS.map((k) => `${b}:${w}:${k}`));
const info = (key) => {
  const [b, w, kind] = key.split(':');
  return { key, batter: names.get(b), bowler: names.get(w), kind };
};

function prompt(items) {
  return (
    `You are a lively T20 television commentator. For each item write ${LINES_PER_KEY} different commentary lines for that one delivery.\n` +
    'Rules for every line: at most eighteen words; use only the batter and bowler named in that item (full name or surname); ' +
    'describe exactly that outcome and nothing that contradicts it; byes and leg byes are extras credited to nobody; ' +
    'no scores, totals, records, statistics, crowd, weather or history; no free hits; ' +
    'no digits and no number words except the outcome itself ("one" for a single, "two", "three", "four", "six"); ' +
    'do not say "wide" unless the outcome is a wide.\n' +
    'Make the lines vivid and varied, like live television: the shot, the length, the line, the fielding or the reaction, ' +
    'and vary the sentence shapes (sometimes start with the bowler, sometimes with an exclamation).\n' +
    `Return JSON: {"items": [{"key": "<key>", "lines": [${Array(LINES_PER_KEY).fill('"..."').join(', ')}]}]}\n` +
    `Items: ${JSON.stringify(items.map(({ key, batter, bowler, kind }) => ({ key, batter, bowler, outcome: OUTCOME[kind] })))}`
  );
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ask(items) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`, {
        method: 'POST',
        signal: AbortSignal.timeout(90_000),
        headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt(items) }] }],
          generationConfig: { temperature: 0.95, responseMimeType: 'application/json', maxOutputTokens: 8000 },
        }),
      });
      if (res.status === 429) {
        const wait = Number(res.headers.get('retry-after')) || 30;
        console.warn(`  rate limited; waiting ${wait} s`);
        await sleep(wait * 1000);
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      return body?.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    } catch (err) {
      console.warn(`  request failed (${err?.message}); retrying`);
      await sleep(5000 * (attempt + 1));
    }
  }
  return null;
}

function parse(text) {
  try {
    const raw = JSON.parse(String(text).trim().replace(/^\`\`\`(?:json)?\s*|\s*\`\`\`$/g, ''));
    const list = Array.isArray(raw) ? raw : raw?.items ?? [];
    return new Map(list.filter((x) => typeof x?.key === 'string' && Array.isArray(x.lines)).map((x) => [x.key, x.lines]));
  } catch {
    return new Map();
  }
}

// Progress is saved after every request (git-ignored), so a stopped run resumes.
const CHECKPOINT = fileURLToPath(new URL('../.library-progress.json', import.meta.url));
const library = !TRIAL && existsSync(CHECKPOINT) ? JSON.parse(readFileSync(CHECKPOINT, 'utf8')) : {};
const rejected = [];
let requests = 0;
let pending = allKeys.filter((k) => !library[k]);
if (Object.keys(library).length) console.log(`resuming: ${Object.keys(library).length} keys already done`);
const perRequest = PAIRS_PER_REQUEST * TEMPLATE_KINDS.length;
for (let pass = 1; pass <= MAX_PASSES && pending.length; pass++) {
  const batches = [];
  for (let i = 0; i < pending.length; i += perRequest) batches.push(pending.slice(i, i + perRequest));
  const run = TRIAL ? batches.slice(0, TRIAL) : batches;
  console.log(`pass ${pass}: ${pending.length} keys in ${run.length} requests (${MODEL})`);
  const failed = [];
  for (const [i, batch] of run.entries()) {
    const items = batch.map(info);
    const text = await ask(items);
    requests += 1;
    const got = text ? parse(text) : new Map();
    let kept = 0;
    for (const it of items) {
      const lines = [...new Set((got.get(it.key) ?? []).map((l) => String(l).trim()))];
      const good = lines.filter((l) => validLibraryLine(l, { kind: it.kind, batter: it.batter, bowler: it.bowler }));
      for (const l of lines) if (!good.includes(l)) rejected.push(`${it.key}: ${l}`);
      if (good.length >= 2) {
        library[it.key] = good.slice(0, LINES_PER_KEY);
        kept += 1;
      } else failed.push(it.key);
    }
    if (!TRIAL) writeFileSync(CHECKPOINT, JSON.stringify(library));
    console.log(`  ${new Date().toISOString().slice(11, 19)} request ${i + 1}/${run.length}: ${kept}/${items.length} keys kept, total ${Object.keys(library).length}`);
    await sleep(PACE_MS);
  }
  pending = TRIAL ? [] : failed;
}

const lineCount = Object.values(library).reduce((s, l) => s + l.length, 0);
console.log(`requests: ${requests}; keys with AI lines: ${Object.keys(library).length}/${TRIAL ? TRIAL * perRequest : allKeys.length}; lines: ${lineCount}; rejected lines: ${rejected.length}`);
for (const r of rejected.slice(0, 10)) console.log('  rejected:', r);
if (TRIAL) {
  for (const [k, v] of Object.entries(library).slice(0, 6)) console.log(' ', k, JSON.stringify(v));
  console.log('trial only: nothing written');
} else {
  const out = (f) => fileURLToPath(new URL(`../server/src/ai/${f}`, import.meta.url));
  const sorted = Object.fromEntries(allKeys.filter((k) => library[k]).map((k) => [k, library[k]]));
  writeFileSync(out('library.json'), JSON.stringify(sorted, null, 1) + '\n');
  writeFileSync(
    out('library.meta.json'),
    JSON.stringify({ origin: 'ai', provider: 'gemini', model: MODEL, generatedAt: new Date().toISOString(), keys: Object.keys(sorted).length, totalKeys: allKeys.length, lines: lineCount, requests }, null, 2) + '\n',
  );
  console.log('wrote server/src/ai/library.json and library.meta.json');
}
