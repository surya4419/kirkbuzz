// Two instances behind Redis (spec section 15, R7; G1). Run: npm run test:two-instances
// Needs REDIS_URL and MONGODB_URI (a dev database: this test plays balls into it).
// Starts two separate server processes on PORT_A / PORT_B and checks that clients on
// either instance see the same balls and chat, that rate limits and predictions are
// shared, that an admin action on the standby reaches the simulator, and that killing
// the simulator instance hands over to the other one with no gap or duplicate seq.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import WebSocket from 'ws';

const PORT_A = Number(process.env.PORT_A ?? 3101);
const PORT_B = Number(process.env.PORT_B ?? 3102);
if (!process.env.REDIS_URL) {
  console.error('REDIS_URL is required');
  process.exit(2);
}
if (/\/krikbuzz(\?|$)/.test(process.env.MONGODB_URI ?? '')) {
  console.error('Refusing to run against the live database (/krikbuzz). Use a dev database.');
  process.exit(2);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, pass, detail = '') => {
  results.push(pass);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};

function startInstance(label, port) {
  const child = spawn(process.execPath, ['server/src/index.js'], {
    env: { ...process.env, PORT: String(port), WORKERS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const inst = { label, port, child, holder: false, exited: false };
  const onLine = (buf) => {
    const text = String(buf);
    if (text.includes('simulator lock acquired')) inst.holder = true;
    if (text.includes('simulator lock lost')) inst.holder = false;
  };
  child.stdout.on('data', onLine);
  child.stderr.on('data', onLine);
  child.on('exit', () => (inst.exited = true));
  return inst;
}

async function waitHealthy(port, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) return true;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  return false;
}

const api = (port) => async (method, path, body, token) => {
  const r = await fetch(`http://127.0.0.1:${port}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
};

function client(port, since) {
  const url = `ws://127.0.0.1:${port}/ws?matchId=demo${since != null ? `&since=${since}` : ''}`;
  const c = { seqs: [], at: new Map(), chats: [], ws: new WebSocket(url) };
  c.ws.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.type === 'ball') {
      c.seqs.push(m.seq);
      c.at.set(m.seq, Date.now());
    }
    if (m.type === 'chat') c.chats.push({ text: m.text, at: Date.now() });
  });
  c.ws.on('error', () => {});
  c.open = new Promise((r) => c.ws.once('open', r));
  return c;
}
const consecutive = (xs) => xs.every((s, i) => i === 0 || s === xs[i - 1] + 1);

const A = startInstance('A', PORT_A);
const B = startInstance('B', PORT_B);
const cleanup = () => {
  for (const i of [A, B]) if (!i.exited) i.child.kill('SIGTERM');
};
process.on('exit', cleanup);

try {
  check('both instances start', (await waitHealthy(PORT_A)) && (await waitHealthy(PORT_B)));
  // Wait for one of them to take the simulator lock and start bowling.
  const lockBy = Date.now() + 45_000;
  while (!A.holder && !B.holder && Date.now() < lockBy) await sleep(250);
  check('exactly one instance holds the simulator lock', A.holder !== B.holder, `holder=${A.holder ? 'A' : B.holder ? 'B' : 'none'}`);
  const holder = A.holder ? A : B;
  const standby = holder === A ? B : A;

  // 1. Same balls on both instances.
  const clients = [...Array(25)].map(() => client(PORT_A)).concat([...Array(25)].map(() => client(PORT_B)));
  await Promise.all(clients.map((c) => c.open));
  await sleep(20_000);
  const all = [...new Set(clients.flatMap((c) => c.seqs))].sort((x, y) => x - y).slice(1, -1);
  let missing = 0;
  let spread = 0;
  for (const s of all) {
    const ts = clients.map((c) => c.at.get(s)).filter(Boolean);
    missing += clients.length - ts.length;
    spread = Math.max(spread, Math.max(...ts) - Math.min(...ts));
  }
  // 20 s at one ball per 2.5 s is 8 balls; allow for the edges and the first tick.
  check('25 clients per instance get identical balls', all.length >= 4 && missing === 0 && clients.every((c) => consecutive(c.seqs)), `${all.length} balls, missing ${missing}`);
  check('the spread between instances stays under 1 s', spread < 1000, `${spread} ms`);

  // 2. Chat crosses instances.
  const onA = api(PORT_A);
  const onB = api(PORT_B);
  const pw = crypto.randomBytes(12).toString('hex');
  const su = await onA('POST', '/auth/signup', { email: `two-${Date.now()}@example.com`, password: pw, name: 'TwoInst' });
  const tok = su.body.token;
  const tag = crypto.randomBytes(3).toString('hex');
  const sentAt = Date.now();
  await onA('POST', '/matches/demo/chat', { text: `hello from A ${tag}` }, tok);
  await sleep(1000);
  const seenOnB = clients.slice(25).filter((c) => c.chats.some((m) => m.text === `hello from A ${tag}` && m.at - sentAt < 1500)).length;
  check('chat posted on A reaches clients on B', seenOnB === 25, `${seenOnB}/25`);
  await onB('POST', '/matches/demo/chat', { text: `hello from B ${tag}` }, tok);
  await sleep(1000);
  const seenOnA = clients.slice(0, 25).filter((c) => c.chats.some((m) => m.text === `hello from B ${tag}`)).length;
  check('chat posted on B reaches clients on A', seenOnA === 25, `${seenOnA}/25`);

  // 3. Shared rate limit: two posts above, three more on A, the sixth on B.
  for (let i = 0; i < 3; i++) await onA('POST', '/matches/demo/chat', { text: `burst ${i} ${tag}` }, tok);
  const sixth = await onB('POST', '/matches/demo/chat', { text: `sixth ${tag}` }, tok);
  check('the chat limit is shared: the 6th message, sent to the other instance, is 429', sixth.status === 429 && !!sixth.headers.get('retry-after'), `${sixth.status}`);

  // 4. Predictions agree across instances (the standby forwards to the simulator instance).
  const w = (await onB('GET', '/matches/demo')).body.predictionWindow;
  const p1 = await api(standby.port)('POST', '/matches/demo/predictions', { innings: w.innings, over: w.over, bucket: '6-10' }, tok);
  const p2 = await api(holder.port)('POST', '/matches/demo/predictions', { innings: w.innings, over: w.over, bucket: '0-5' }, tok);
  check('a prediction sent to the standby is accepted', p1.status === 201, `${p1.status} ${p1.body?.error?.code ?? ''}`);
  check('the same over on the other instance is 409 DUPLICATE', p2.status === 409 && p2.body?.error?.code === 'DUPLICATE', `${p2.status} ${p2.body?.error?.code ?? ''}`);
  const winA = (await onA('GET', '/matches/demo')).body.predictionWindow;
  const winB = (await onB('GET', '/matches/demo')).body.predictionWindow;
  check('both instances report the same open over', JSON.stringify(winA) === JSON.stringify(winB), `${JSON.stringify(winA)} vs ${JSON.stringify(winB)}`);

  // 5. Admin action on the standby reaches the simulator.
  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    const adm = (await api(standby.port)('POST', '/auth/login', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD })).body?.token;
    const paused = await api(standby.port)('POST', '/matches/demo/simulate', { action: 'pause' }, adm);
    const before = clients[0].seqs.length;
    await sleep(6000);
    const stalled = clients[0].seqs.length === before;
    const resumed = await api(standby.port)('POST', '/matches/demo/simulate', { action: 'start' }, adm);
    check('admin pause sent to the standby stops the match; start resumes it', paused.body?.status === 'paused' && stalled && resumed.body?.status === 'running', `${paused.status}/${resumed.status}`);
  }

  // 6. Failover: kill the simulator instance; the standby takes over, seq continues.
  const survivors = holder === A ? clients.slice(25) : clients.slice(0, 25);
  const lastBefore = Math.max(...survivors.map((c) => c.seqs.at(-1) ?? 0));
  holder.child.kill('SIGKILL'); // no clean release: the lock must expire
  const t0 = Date.now();
  while (!standby.holder && Date.now() - t0 < 30_000) await sleep(250);
  const tookOver = standby.holder;
  await sleep(8000);
  const s = survivors[0].seqs;
  const after = s.filter((x) => x > lastBefore);
  const takeoverSec = Math.round((Date.now() - t0 - 8000) / 1000);
  check('the standby takes the lock within 15 s of the simulator instance dying', tookOver && takeoverSec <= 15, `${takeoverSec} s`);
  check('the seq continues with no gap or duplicate', after.length > 0 && consecutive(s) && new Set(s).size === s.length, `last before ${lastBefore}, now ${s.at(-1)}`);

  clients.forEach((c) => c.ws.close());
} catch (err) {
  check('test ran without errors', false, err?.message ?? String(err));
} finally {
  cleanup();
}
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
