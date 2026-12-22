// 50-client fan-out test (Req 7.10, 19.5, 19.6). Run: node tests/realtime.mjs
// Real hub + real `ws` clients on an ephemeral port, in-memory fakes, no MongoDB.
import http from 'node:http';
import { performance } from 'node:perf_hooks';
import WebSocket from 'ws';
import { createHub } from '../server/src/ws/hub.js';
import { createRingBuffer } from '../server/src/ws/ringBuffer.js';

const CLIENTS = 50;
const BALLS = 60;
const DEADLINE_MS = 1000;
const MATCH = 'demo';

const rec = (seq) => ({
  matchId: MATCH, seq, cycle: 1, innings: 1, over: Math.floor((seq - 1) / 6), ball: ((seq - 1) % 6) + 1,
  delivery: seq, legal: true, batter: 'f1', nonStriker: 'f2', bowler: 'c7', runs: 1, extras: 0,
  extraType: null, totalRuns: 1, wicket: false, dismissal: null,
  score: { runs: seq, wickets: 0, overs: '0.1', runRate: 6, target: null },
  commentary: 'x', commentarySource: 'library', timestamp: Date.now(),
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const fail = (client, seq, why) => {
  failures.push({ client, seq, why });
  console.error(`FAIL client=${client} seq=${seq} ${why}`);
};

const ring = createRingBuffer();
ring.push(rec(1)); // latest = 1; clients connect with since=1 and receive balls 2..BALLS+1
const hub = createHub({
  getRing: () => ring,
  store: { ballsSince: async () => [], maxSeq: async () => 1 },
  isKnownMatch: (id) => id === MATCH,
});
const server = http.createServer();
hub.attach(server);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const { port } = server.address();

const publishedAt = new Map(); // seq -> performance.now()
const state = []; // per client { id, seqs: [], bad }

const sockets = [];
for (let i = 0; i < CLIENTS; i++) {
  const id = `client-${i + 1}`;
  const st = { id, seqs: [] };
  state.push(st);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${MATCH}&since=1`);
  ws.on('message', (raw) => {
    const arrived = performance.now();
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    if (m.type !== 'ball') return;
    const pub = publishedAt.get(m.seq);
    if (pub === undefined) { fail(id, m.seq, 'unexpected seq'); return; }
    if (st.seqs.includes(m.seq)) fail(id, m.seq, 'duplicate');
    else if (st.seqs.length && m.seq !== st.seqs[st.seqs.length - 1] + 1) {
      fail(id, m.seq, `gap after ${st.seqs[st.seqs.length - 1]}`);
    }
    if (arrived - pub > DEADLINE_MS) fail(id, m.seq, `late by ${Math.round(arrived - pub)} ms`);
    st.seqs.push(m.seq);
  });
  ws.on('error', (e) => fail(id, 0, `socket error ${e.message}`));
  sockets.push(ws);
}
await Promise.all(sockets.map((ws, i) => new Promise((res) => {
  ws.once('open', res);
  ws.once('error', res);
})));
await sleep(300); // let every server-side onConnect finish replay and go live

for (let seq = 2; seq <= BALLS + 1; seq++) {
  const b = rec(seq);
  ring.push(b);
  publishedAt.set(seq, performance.now());
  hub.broadcast(MATCH, b);
  await sleep(10);
}
await sleep(DEADLINE_MS + 200);

for (const st of state) {
  const got = new Set(st.seqs);
  for (let seq = 2; seq <= BALLS + 1; seq++) if (!got.has(seq)) fail(st.id, seq, 'missing');
}

sockets.forEach((ws) => ws.terminate());
hub.close();
server.close();

if (failures.length) {
  console.error(`realtime: FAILED (${failures.length} problems)`);
  process.exit(1);
}
console.log(`realtime: OK ${CLIENTS} clients x ${BALLS} balls, all on time, consecutive, no duplicates`);
process.exit(0);
