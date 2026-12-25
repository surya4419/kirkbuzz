// Live-link reconnect checks (spec section 15, R2 and R3).
// Run: WS_URL=wss://<host>/ws?matchId=demo node tests/reconnect.live.mjs
//  R2: listen, disconnect for 20 s, reconnect with since=lastSeq: the missed balls come
//      first, in order, then live balls, with no gap or duplicate.
//  R3: 100 reconnects during live play, each resuming from the last seq seen: the
//      combined stream has no gap, duplicate or reorder.
import WebSocket from 'ws';

const BASE = process.env.WS_URL;
if (!BASE) {
  console.error('Set WS_URL, e.g. wss://your-app.onrender.com/ws?matchId=demo');
  process.exit(2);
}
const withSince = (since) => `${BASE}${BASE.includes('?') ? '&' : '?'}since=${since}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Open a socket and collect ball seqs; resolves { seqs, close() } once open. */
function listen(url) {
  return new Promise((resolve, reject) => {
    const seqs = [];
    const ws = new WebSocket(url);
    ws.on('message', (d) => {
      const m = JSON.parse(d);
      if (m.type === 'ball') seqs.push(m.seq);
    });
    ws.once('open', () => resolve({ seqs, close: () => new Promise((r) => (ws.once('close', r), ws.close())) }));
    ws.once('error', reject);
  });
}

const consecutive = (xs) => xs.every((s, i) => i === 0 || s === xs[i - 1] + 1);

async function r2() {
  const a = await listen(BASE);
  await sleep(6000);
  await a.close();
  const lastSeq = a.seqs.at(-1);
  await sleep(20_000);
  const b = await listen(withSince(lastSeq));
  await sleep(6000);
  await b.close();
  const stream = [...a.seqs, ...b.seqs];
  const missed = b.seqs.filter((s) => s <= lastSeq + 8); // about 20 s of balls at 2.5 s each
  const pass = a.seqs.length > 0 && b.seqs[0] === lastSeq + 1 && consecutive(stream) && missed.length >= 7;
  return { name: 'R2 disconnect 20 s then since=lastSeq', before: a.seqs.length, lastSeq, replayStartsAt: b.seqs[0], after: b.seqs.length, pass };
}

async function r3(rounds = 100) {
  const all = [];
  let first = await listen(BASE);
  await sleep(3000);
  await first.close();
  all.push(...first.seqs);
  for (let i = 0; i < rounds; i++) {
    const c = await listen(withSince(all.at(-1)));
    await sleep(150 + Math.floor(Math.random() * 350));
    await c.close();
    all.push(...c.seqs);
  }
  const dupes = all.length - new Set(all).size;
  const pass = all.length > 0 && dupes === 0 && consecutive(all);
  return { name: `R3 ${rounds} reconnects during broadcasts`, balls: all.length, from: all[0], to: all.at(-1), duplicates: dupes, pass };
}

const results = [await r2(), await r3()];
for (const r of results) console.log(r);
process.exit(results.every((r) => r.pass) ? 0 : 1);
