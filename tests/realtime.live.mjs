// Live-link realtime check (spec section 15, R1 and R4).
// Run: WS_URL=wss://<host>/ws?matchId=demo node tests/realtime.live.mjs
// 50 clients for 60 s. Passes when every client receives every ball (edges ignored),
// the spread between the first and last client per ball is under 1 s, seqs arrive in
// order without duplicates, and no gap between consecutive balls exceeds 3 s.
import WebSocket from 'ws';

const URL = process.env.WS_URL;
if (!URL) {
  console.error('Set WS_URL, e.g. wss://your-app.onrender.com/ws?matchId=demo');
  process.exit(2);
}
const CLIENTS = Number(process.env.CLIENTS ?? 50);
const DURATION_MS = Number(process.env.DURATION_MS ?? 60_000);

const clients = Array.from({ length: CLIENTS }, () => {
  const got = new Map();
  const order = [];
  let serverTs = new Map();
  const ws = new WebSocket(URL);
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.type !== 'ball') return;
    order.push(m.seq);
    if (!got.has(m.seq)) got.set(m.seq, Date.now());
    serverTs.set(m.seq, Date.parse(m.timestamp));
  });
  ws.on('error', (e) => console.error('client error:', e.message));
  return { ws, got, order, serverTs };
});

setTimeout(() => {
  const all = [...new Set(clients.flatMap((c) => [...c.got.keys()]))].sort((a, b) => a - b);
  const seqs = all.slice(1, -1); // ignore edges: clients connect and close at slightly different times
  let missing = 0;
  let worst = 0;
  for (const s of seqs) {
    const times = clients.map((c) => c.got.get(s)).filter(Boolean);
    missing += clients.length - times.length;
    worst = Math.max(worst, Math.max(...times) - Math.min(...times));
  }
  const badOrder = clients.filter((c) => c.order.some((s, i) => i > 0 && s <= c.order[i - 1])).length;
  // R4: gaps between consecutive balls, from the server timestamps.
  const ts = clients[0].serverTs;
  const keys = [...ts.keys()].sort((a, b) => a - b);
  let maxGap = 0;
  for (let i = 1; i < keys.length; i++) if (keys[i] === keys[i - 1] + 1) maxGap = Math.max(maxGap, ts.get(keys[i]) - ts.get(keys[i - 1]));
  const pass = seqs.length > 0 && missing === 0 && worst < 1000 && badOrder === 0 && maxGap <= 3000;
  console.log({ clients: CLIENTS, balls: seqs.length, missing, worstSpreadMs: worst, clientsOutOfOrder: badOrder, maxGapBetweenBallsMs: maxGap, pass });
  clients.forEach((c) => c.ws.close());
  process.exit(pass ? 0 : 1);
}, DURATION_MS);
