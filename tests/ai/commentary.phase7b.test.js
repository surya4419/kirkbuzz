/**
 * Commentary tests, Phase 7b (task 17.5). Requirements 12.3, 12.4, 12.6, 12.7, 12.8, 12.9, 12.10, 12.11, 19.3.
 *
 * I-ID mapping (same sheet as tests/ai/commentary.phase7a.test.js):
 *   I1-I5b  Phase 7a, see commentary.phase7a.test.js
 *   I6      batching / presence / budget (this file). Each case has its own suffix in the test name:
 *     I6a  batch cadence: one Gemini request per COMMENTARY_BATCH balls
 *     I6b  zero Gemini calls while nobody watches; batching resumes when someone watches
 *     I6c  budget cap (no transport call at the cap) and the next-UTC-day reset, fake clock
 *     I6d  the usage count is incremented exactly once per call (success, error, garbage, timeout)
 *     I6e  a partly invalid batch keeps the valid lines and drops the rest
 *     I6f  no retry after an error, timeout or garbage reply
 *     I6g  the tick never waits on Gemini (a never-resolving Gemini does not delay ball broadcast)
 *     I6h  source is 'gemini' only for a validated pending line (code-fenced reply included)
 *     I6i  Property 29 re-run with real batch parsing (plain, fenced, prefixed, garbage replies)
 *   I7-I10  Phase 7c ask / summary cases (19.8)
 *
 * Real: simulator, look-ahead batcher (parsing and validation), budget, Gemini client, createCommentaryFor,
 *       selectLine, validator, templates, buildBallMessage.
 * Fakes: Gemini transport (scripted), usage store, ball store, presence, clock, rng, timers, broadcast.
 */
import { describe, it, expect, vi } from 'vitest';
import * as fc from 'fast-check';
import { createSimulator } from '../../server/src/sim/simulator.js';
import { newInningsState } from '../../server/src/sim/roster.js';
import { sampleOutcome } from '../../server/src/sim/sampler.js';
import { createLookAhead, predictFrom } from '../../server/src/ai/batcher.js';
import { createBudget } from '../../server/src/ai/budget.js';
import { createGeminiClient } from '../../server/src/ai/geminiClient.js';
import { libraryKey, loadLibrary } from '../../server/src/ai/commentary.js';
import { validateLine } from '../../server/src/ai/validator.js';
import { createCommentaryFor, defaultPlayerNames } from '../../server/src/index.js';
import { buildBallMessage } from '../../server/src/ws/messages.js';
import { createFakeClock } from '../../server/src/lib/clock.js';
import { createSeededRng } from '../../server/src/lib/rng.js';
import { arbGeminiBatch } from '../properties/geminiGenerators.js';

const names = defaultPlayerNames();
const squadNames = [...names.values()];
const T0 = 1_700_000_000_000; // 2023-11-14 UTC
const DAY_MS = 24 * 60 * 60 * 1000;

const LINES = [
  'Lovely timing, that races away.',
  'Tight line and the batter stays put.',
  'A fine delivery that keeps the batter honest.',
  'Solid defence, no risk taken.',
  'Beautifully played through the covers.',
];
const lineFor = (seq) => LINES[seq % LINES.length];
const seqsIn = (prompt) => [...prompt.matchAll(/^seq (\d+):/gm)].map((m) => Number(m[1]));
const okReply = (prompt, textFor = lineFor) =>
  JSON.stringify({ lines: seqsIn(prompt).map((seq) => ({ seq, text: textFor(seq) })) });

function makeStore() {
  const balls = [];
  return {
    balls,
    async insertBall(b) {
      balls.push(structuredClone(b));
    },
    async maxSeq() {
      return balls.reduce((m, b) => Math.max(m, b.seq), 0);
    },
    async lastBalls(_id, n) {
      return balls.slice(-n);
    },
  };
}

/**
 * script(callNo, prompt) returns a reply string, an Error (transport failure) or 'hang' (never resolves).
 * Default: a valid reply for every requested seq.
 */
function makeRig({ batch = 3, watching = true, cap = 1000, script = (_n, prompt) => okReply(prompt), timeoutMs = 1000, delayMs = 0 } = {}) {
  const clock = createFakeClock(T0);
  const state = { watching };
  const usage = new Map();
  const incs = [];
  const usageStore = {
    get: async (day) => usage.get(day) ?? 0,
    inc: async (day) => {
      incs.push(day);
      usage.set(day, (usage.get(day) ?? 0) + 1);
    },
  };
  const budget = createBudget({ cap, store: usageStore, clock });
  const prompts = [];
  const transport = async ({ prompt }) => {
    prompts.push(prompt);
    const step = script(prompts.length, prompt);
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (step === 'hang') return new Promise(() => {});
    if (step instanceof Error) throw step;
    return step;
  };
  const gemini = createGeminiClient({ getConfig: () => ({ GEMINI_API_KEY: 'test-key' }), transport, budget, log: () => {} });
  const lookAheadRng = createSeededRng(11);
  const lookAhead = createLookAhead({
    drawOutcome: () => sampleOutcome(lookAheadRng),
    gemini,
    names,
    squadNames,
    timeoutMs,
  });
  const commentaryFor = createCommentaryFor({
    library: {}, // no library: any non-gemini line is a template line
    pendingLines: lookAhead.pendingLines,
    rng: createSeededRng(3),
  });

  const store = makeStore();
  const scheduled = [];
  const broadcasts = [];
  const sim = createSimulator({
    store,
    rng: createSeededRng(5),
    clock,
    ballIntervalMs: 1000,
    onError: (e) => {
      throw e;
    },
    timers: { setTimeout: (fn) => scheduled.push(fn), clearTimeout: () => {} },
    commentaryFor,
    broadcast: (_id, record) => broadcasts.push(record),
    lookAhead,
    presence: { someoneWatching: () => state.watching },
    commentaryBatch: batch,
  });

  const flush = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  };
  /** Fire one delivery tick, then let in-flight promises settle. */
  const tick = async () => {
    const fn = scheduled.pop();
    await fn();
    await flush();
  };
  return { sim, store, clock, state, usage, incs, prompts, lookAhead, broadcasts, tick, flush, scheduled };
}

async function started(rig) {
  await rig.sim.start();
  return rig;
}

describe('Commentary batching, presence and budget (Phase 7b)', () => {
  it('I6a batch cadence: one request per COMMENTARY_BATCH balls, covering the next consecutive seqs', async () => {
    const rig = await started(makeRig({ batch: 3 }));
    for (let i = 0; i < 7; i++) await rig.tick();
    expect(rig.prompts).toHaveLength(3); // after ticks 1, 4 and 7
    expect(rig.prompts.map(seqsIn)).toEqual([
      [2, 3, 4],
      [5, 6, 7],
      [8, 9, 10],
    ]);
    // Balls 2 to 7 were described by Gemini, ball 1 had no batch yet.
    expect(rig.store.balls.map((b) => b.commentaryOrigin)).toEqual([
      'template', 'gemini', 'gemini', 'gemini', 'gemini', 'gemini', 'gemini',
    ]);
    rig.sim.stop();
  });

  it('I6b zero Gemini calls while nobody watches; batching resumes when someone watches', async () => {
    const rig = await started(makeRig({ batch: 3, watching: false }));
    for (let i = 0; i < 8; i++) await rig.tick();
    expect(rig.prompts).toHaveLength(0);
    expect(rig.incs).toHaveLength(0);
    expect(rig.lookAhead.planned.size).toBe(0); // nothing pre-drawn either
    expect(rig.store.balls.every((b) => b.commentaryOrigin === 'template')).toBe(true);

    rig.state.watching = true;
    await rig.tick();
    expect(rig.prompts).toHaveLength(1);
    expect(seqsIn(rig.prompts[0])).toEqual([10, 11, 12]);
    rig.sim.stop();
  });

  it('I6c budget cap stops the network call at AI_DAILY_CAP and the next UTC day starts at 0', async () => {
    const rig = await started(makeRig({ batch: 1, cap: 2 }));
    for (let i = 0; i < 5; i++) await rig.tick();
    expect(rig.prompts).toHaveLength(2); // calls 3 to 5 got BUDGET without touching the transport
    expect(rig.incs).toHaveLength(2);
    expect(rig.usage.get('2023-11-14')).toBe(2);
    // Capped balls fall back to the template line.
    expect(rig.store.balls.map((b) => b.commentaryOrigin)).toEqual([
      'template', 'gemini', 'gemini', 'template', 'template',
    ]);

    rig.clock.advance(DAY_MS); // 2023-11-15 UTC
    await rig.tick();
    expect(rig.prompts).toHaveLength(3);
    expect(rig.usage.get('2023-11-15')).toBe(1);
    expect(rig.usage.get('2023-11-14')).toBe(2);
    rig.sim.stop();
  });

  it('I6d the count is incremented exactly once per call: success, error, garbage and timeout', async () => {
    const steps = [undefined, new Error('boom'), 'this is not json', 'hang'];
    const rig = await started(
      makeRig({ batch: 1, timeoutMs: 30, script: (n, prompt) => steps[n - 1] ?? okReply(prompt) }),
    );
    for (let i = 1; i <= 4; i++) {
      await rig.tick();
      await vi.waitFor(() => expect(rig.incs).toHaveLength(i));
      await rig.flush();
    }
    expect(rig.prompts).toHaveLength(4);
    expect(rig.incs).toEqual(Array(4).fill('2023-11-14'));
    expect(rig.usage.get('2023-11-14')).toBe(4);
    rig.sim.stop();
  });

  it('I6e a partly invalid batch keeps the valid lines and drops the rest', async () => {
    const replies = {
      2: 'Lovely timing, that races away.',
      3: 'That one went for 4 runs.', // digit
      4: 'Superb from Zorblax today.', // invented name
    };
    const rig = await started(
      makeRig({
        batch: 3,
        script: (_n, prompt) =>
          JSON.stringify({
            lines: [...seqsIn(prompt).map((seq) => ({ seq, text: replies[seq] })), { seq: 99, text: 'Never asked for.' }],
          }),
      }),
    );
    await rig.tick();
    expect([...rig.lookAhead.pendingLines]).toEqual([[2, replies[2]]]);
    await rig.tick();
    await rig.tick();
    await rig.tick();
    const [, b2, b3, b4] = rig.store.balls;
    expect(b2).toMatchObject({ seq: 2, commentary: replies[2], commentaryOrigin: 'gemini' });
    expect(b3.commentaryOrigin).toBe('template');
    expect(b4.commentaryOrigin).toBe('template');
    for (const b of [b3, b4]) expect(validateLine(b.commentary, { squadNames })).toEqual({ ok: true });
    rig.sim.stop();
  });

  it.each([
    ['error', () => Object.assign(new Error('HTTP_500'), { status: 500 })],
    ['timeout', () => 'hang'],
    ['garbage', () => '<<< not json at all >>>'],
  ])('I6f no retry after a failed batch (%s)', async (_label, failure) => {
    const rig = await started(
      makeRig({ batch: 3, timeoutMs: 30, script: (n, prompt) => (n === 1 ? failure() : okReply(prompt)) }),
    );
    await rig.tick();
    await vi.waitFor(() => expect(rig.incs).toHaveLength(1));
    await rig.flush();
    expect(rig.lookAhead.pendingLines.size).toBe(0);

    await rig.tick(); // ball 2
    expect(rig.prompts).toHaveLength(1); // no retry for seqs 2 to 4
    expect(rig.store.balls.slice(1).every((b) => b.commentaryOrigin === 'template')).toBe(true);

    await rig.tick(); // ball 3: one planned ball left, so the next batch is requested ahead
    expect(rig.prompts).toHaveLength(2);
    expect(seqsIn(rig.prompts[1])).toEqual([5, 6, 7]);
    rig.sim.stop();
  });

  it('I6g the tick never waits on Gemini: a never-resolving Gemini does not delay ball broadcast', async () => {
    const rig = await started(makeRig({ batch: 1, timeoutMs: 100, script: () => 'hang' }));
    const t0 = performance.now();
    await rig.tick();
    await rig.tick();
    await rig.tick();
    expect(performance.now() - t0).toBeLessThan(90); // well inside the 100 ms Gemini timeout
    expect(rig.broadcasts.map((b) => b.seq)).toEqual([1, 2, 3]);
    expect(rig.prompts).toHaveLength(1); // one batch in flight, no pile-up
    expect(rig.incs).toHaveLength(0); // still pending

    await vi.waitFor(() => expect(rig.incs).toHaveLength(1)); // timeout releases the batch
    await rig.flush();
    await rig.tick();
    expect(rig.prompts).toHaveLength(2);
    rig.sim.stop();
  });

  it('I6h source is gemini only for a validated pending line (code-fenced reply, one bad line)', async () => {
    const rig = await started(
      makeRig({
        batch: 3,
        script: (_n, prompt) => {
          const seqs = seqsIn(prompt);
          const lines = seqs.map((seq, i) => ({ seq, text: i === 2 ? 'He hit 4 there.' : lineFor(seq) }));
          return `Here is the commentary:\n\`\`\`json\n${JSON.stringify({ lines })}\n\`\`\``;
        },
      }),
    );
    for (let i = 0; i < 4; i++) await rig.tick();
    const [b1, b2, b3, b4] = rig.store.balls;
    expect(b1.commentaryOrigin).toBe('template'); // played before any batch
    expect(b2).toMatchObject({ commentary: lineFor(2), commentaryOrigin: 'gemini' });
    expect(b3).toMatchObject({ commentary: lineFor(3), commentaryOrigin: 'gemini' });
    expect(b4.commentaryOrigin).toBe('template'); // its line failed validation
    expect(b4.commentary).not.toContain('4');
    for (const b of rig.store.balls) {
      expect(buildBallMessage(b).commentarySource).toBe(b.commentaryOrigin === 'template' ? 'template' : 'ai');
    }
    // Lines for balls 2 and 3 were consumed; tick 4 requested the next batch (seqs 5 to 7, the third invalid).
    expect([...rig.lookAhead.pendingLines.keys()]).toEqual([5, 6]);
    rig.sim.stop();
  });
});

describe('Look-ahead timing and Gemini failure log (I6j)', () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  it('I6j with a delayed Gemini, every ball after the initial batch is labelled gemini', async () => {
    // Round trip 50 ms, one ball every 20 ms, batch of 6: lead is 3 balls (60 ms).
    const rig = await started(makeRig({ batch: 6, delayMs: 50 }));
    for (let i = 0; i < 24; i++) {
      await rig.tick();
      await sleep(20);
    }
    const balls = rig.store.balls;
    // The initial batch covers seqs 2 to 7 and may miss; it is the only one allowed to.
    for (const b of balls.filter((x) => x.seq >= 8)) {
      expect(b.commentaryOrigin, `seq ${b.seq}`).toBe('gemini');
    }
    // One call per batch of 6 balls, never overlapping, consecutive seqs.
    const batches = rig.prompts.map(seqsIn);
    for (let i = 0; i < batches.length; i++) expect(batches[i]).toEqual(Array.from({ length: 6 }, (_, k) => 2 + i * 6 + k));
    expect(batches.length).toBe(Math.ceil((balls.length - 1 + 3) / 6));
    rig.sim.stop();
  });

  it('I6j the plan continues across innings and cycle boundaries', () => {
    const outcomes = Array.from({ length: 700 }, () => ({ type: 'runs', runs: 0 }));
    const { balls, state } = predictFrom({ simState: newInningsState(1), nextSeq: 1, outcomes });
    expect(balls).toHaveLength(700);
    expect(balls.map((b) => b.seq)).toEqual(Array.from({ length: 700 }, (_, i) => i + 1));
    expect(new Set(balls.map((b) => b.ball.innings))).toEqual(new Set([1, 2]));
    expect(state.status).toBeDefined();
  });

  it('I6j balls played are exactly the pre-drawn outcomes', async () => {
    const rig = await started(makeRig({ batch: 6 }));
    const seen = new Map();
    for (let i = 0; i < 30; i++) {
      await rig.tick();
      for (const [seq, o] of rig.lookAhead.planned) if (!seen.has(seq)) seen.set(seq, structuredClone(o));
    }
    for (const b of rig.store.balls) {
      const o = seen.get(b.seq);
      if (!o) continue;
      if (b.legal && b.extraType !== 'bye') expect(Boolean(b.wicket)).toBe(o.type === 'wicket');
      expect(b.commentaryOrigin, `seq ${b.seq}`).toBe('gemini');
    }
    expect(seen.size).toBeGreaterThan(20);
    rig.sim.stop();
  });

  it('I6j failure log has purpose, reason and status, never the key or prompt, and is rate limited', async () => {
    const lines = [];
    let t = 0;
    const err = Object.assign(new Error('HTTP_404 SECRET-PROMPT'), { status: 404, apiStatus: 'NOT_FOUND' });
    const client = createGeminiClient({
      getConfig: () => ({ GEMINI_API_KEY: 'SECRET-KEY-123', GEMINI_MODEL: 'nope' }),
      transport: async () => {
        throw err;
      },
      log: (l) => lines.push(l),
      now: () => t,
    });
    for (let i = 0; i < 5; i++) await client.generate({ purpose: 'commentary', prompt: 'SECRET-PROMPT' });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('purpose=commentary');
    expect(lines[0]).toContain('reason=ERROR');
    expect(lines[0]).toContain('status=404');
    expect(lines[0]).toContain('NOT_FOUND');
    expect(lines[0]).toContain('check GEMINI_MODEL and GEMINI_API_KEY');
    expect(lines.join('\n')).not.toMatch(/SECRET/);

    await client.generate({ purpose: 'ask', prompt: 'p' }); // a distinct key logs at once
    expect(lines).toHaveLength(2);

    t = 61_000;
    await client.generate({ purpose: 'commentary', prompt: 'p' });
    expect(lines).toHaveLength(3);
    expect(lines[2]).toContain('+4 suppressed');
  });

  it('I6j NO_KEY logs one startup notice and nothing per call; the startup line has model and key yes/no only', async () => {
    const lines = [];
    const noKey = createGeminiClient({ getConfig: () => ({ GEMINI_MODEL: 'm-1' }), log: (l) => lines.push(l) });
    noKey.announce();
    for (let i = 0; i < 3; i++) expect(await noKey.generate({ purpose: 'commentary', prompt: 'p' })).toEqual({ ok: false, reason: 'NO_KEY' });
    expect(lines).toEqual([
      '[gemini] model=m-1 key=no',
      'Gemini disabled: GEMINI_API_KEY not set, using library/template commentary',
    ]);

    const withKey = [];
    createGeminiClient({ getConfig: () => ({ GEMINI_API_KEY: 'SECRET-KEY-123' }), log: (l) => withKey.push(l) }).announce();
    expect(withKey).toHaveLength(1);
    expect(withKey[0]).toContain('key=yes');
    expect(withKey[0]).not.toContain('SECRET');
  });
});

describe('I6i Property 29 re-run with real batch parsing', () => {
  const library = loadLibrary();
  const SOURCES = ['gemini', 'library', 'template'];

  const asReply = (batch, shape) => {
    const lines = [...batch].map(([seq, text]) => ({ seq, text }));
    const json = JSON.stringify({ lines });
    switch (shape) {
      case 'fenced':
        return `\`\`\`json\n${json}\n\`\`\``;
      case 'prefixed':
        return `Sure, here you go:\n\`\`\`\n${json}\n\`\`\`\nEnjoy!`;
      case 'array':
        return JSON.stringify(lines);
      default:
        return json;
    }
  };

  async function runBatch(gemini) {
    const rng = createSeededRng(21);
    const la = createLookAhead({ drawOutcome: () => sampleOutcome(rng), gemini, names, squadNames });
    const { predicted, done } = la.requestBatch({ simState: newInningsState(1), nextSeq: 1, batchSize: 12 });
    await done;
    return { la, predicted };
  }

  it('I6i valid and invalid lines in plain, fenced, prefixed and array replies are labelled correctly', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbGeminiBatch(12),
        fc.constantFrom('plain', 'fenced', 'prefixed', 'array'),
        fc.integer({ min: 0, max: 2 ** 31 }),
        async (batch, shape, seed) => {
          const gemini = { generate: async () => ({ ok: true, text: asReply(batch, shape) }) };
          const { la, predicted } = await runBatch(gemini);
          const expected = new Map(
            [...batch]
              .map(([seq, text]) => [seq, text.trim()])
              .filter(([seq, text]) => predicted.some((p) => p.seq === seq) && validateLine(text, { squadNames }).ok),
          );
          expect([...la.pendingLines.keys()].sort((a, b) => a - b)).toEqual([...expected.keys()].sort((a, b) => a - b));

          const cf = createCommentaryFor({ library, pendingLines: la.pendingLines, names, rng: createSeededRng(seed) });
          for (const { seq, ball } of predicted) {
            const r = cf(ball, seq);
            expect(SOURCES).toContain(r.source);
            expect(r.text.trim()).not.toBe('');
            if (expected.has(seq)) {
              expect(r).toEqual({ text: expected.get(seq), source: 'gemini' });
            } else if ((library[libraryKey({ ...ball, seq })] ?? []).length > 0) {
              expect(r.source).toBe('library');
              expect(library[libraryKey(ball)]).toContain(r.text);
            } else {
              expect(r.source).toBe('template');
            }
            if (r.source !== 'gemini') expect(validateLine(r.text, { squadNames })).toEqual({ ok: true });
            const msg = buildBallMessage({ ...ball, seq, commentary: r.text, commentarySource: r.source });
            expect(msg.commentarySource).toBe(r.source === 'template' ? 'template' : 'ai'); // contract value
            expect(msg.commentary).toBe(r.text);
          }
        },
      ),
      { numRuns: 60 },
    );
  });

  it('I6i garbage replies and failed calls store nothing and every ball falls back to library or template', async () => {
    const garbage = ['', 'not json', '{"lines": "oops"}', '```\nnope\n```', '[1,2,3]', 'null', '{"lines":[{"seq":"2","text":5}]}'];
    const failures = [{ ok: false, reason: 'ERROR' }, { ok: false, reason: 'TIMEOUT' }, { ok: false, reason: 'BUDGET' }, null];
    const replies = [...garbage.map((text) => ({ ok: true, text })), ...failures];
    for (const reply of replies) {
      const { la, predicted } = await runBatch({ generate: async () => reply });
      expect(la.pendingLines.size).toBe(0);
      const cf = createCommentaryFor({ library, pendingLines: la.pendingLines, names, rng: createSeededRng(9) });
      for (const { seq, ball } of predicted) {
        const r = cf(ball, seq);
        expect(['library', 'template']).toContain(r.source);
        expect(r.text.trim()).not.toBe('');
      }
    }
  });

  it('I6i a rejecting Gemini client never rejects the batch and stores nothing', async () => {
    const { la } = await runBatch({
      generate: async () => {
        throw new Error('client exploded');
      },
    });
    expect(la.pendingLines.size).toBe(0);
  });
});
