/**
 * Commentary tests, Phase 7a (task 15.6). Requirements 12.1, 12.2, 12.5, 12.6, 12.8, 12.9, 19.3.
 *
 * The spec has no separate I1-I10 test sheet, so the I IDs are mapped as follows
 * (later phases must follow this mapping):
 *   I1   library hit                                    (15.6, this file)
 *   I2   template fallback when no library line         (15.6, this file)
 *   I3   validator rejections: digit, number word, invented name (15.6, this file)
 *   I4   the 120-character limit                        (15.6, this file)
 *   I5   source labelling (library/gemini/template) on the stored ball and the ws message (15.6)
 *   I5b  broadcast within 200 ms of the delivery tick, real simulator pipeline, fakes (15.6)
 *   I6   batching / presence / budget                   (17.5, Phase 7b)
 *   I7-I10 ask / summary cases                          (19.8, Phase 7c)
 *     I7a-I7d ask pipeline (order, refusal lists Intents, forecast refusal, no-data ungrounded)
 *     I8a-I8b ask guards (Guest 401 touches nothing, 6th question 429 uncounted)
 *     I9      ask Gemini failure / timeout / BUDGET falls back to the matcher
 *     I10a-I10c summary (template within 2 s, unavailable publishes nothing, no Gemini while unwatched)
 *     (tests/ai/ask.summary.phase7c.test.js)
 *
 * Real: simulator, createCommentaryFor, selectLine, validator, templates, buildBallMessage.
 * Fakes: ball store, broadcast, clock, rng, timers.
 */
import { describe, it, expect } from 'vitest';
import { engineView } from '../../server/src/ai/backfill.js';
import { createSimulator } from '../../server/src/sim/simulator.js';
import { createCommentaryFor, defaultPlayerNames } from '../../server/src/index.js';
import { libraryKey, loadLibrary } from '../../server/src/ai/commentary.js';
import { validateLine } from '../../server/src/ai/validator.js';
import { buildBallMessage } from '../../server/src/ws/messages.js';
import { createFakeClock as fakeClock } from '../../server/src/lib/clock.js';
import { createSeededRng as seededRng } from '../../server/src/lib/rng.js';

const names = defaultPlayerNames();
const squadNames = [...names.values()];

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

function makeSim({ commentaryFor, rng = seededRng(5), broadcast, timers } = {}) {
  const store = makeStore();
  const sim = createSimulator({
    store,
    rng,
    clock: fakeClock(1_700_000_000_000),
    ballIntervalMs: 1000,
    onError: (e) => {
      throw e;
    },
    timers: timers ?? { setTimeout: () => 0, clearTimeout: () => {} },
    commentaryFor,
    broadcast,
  });
  return { sim, store };
}

describe('Commentary pipeline (Phase 7a)', () => {
  it('I1 library hit: a ball with a library entry gets a library line labelled "library"', async () => {
    const library = loadLibrary();
    const { sim, store } = makeSim({ commentaryFor: createCommentaryFor({ library, rng: seededRng(1) }) });
    await sim.simulate('demo', 'wicket'); // first ball: f1 vs c7, bowled
    const [ball] = store.balls;
    // Library keys use player ids (batterId:bowlerId:outcome).
    const key = libraryKey(engineView(ball));
    expect(Array.isArray(library[key])).toBe(true);
    expect(ball.commentaryOrigin).toBe('library');
    expect(ball.commentarySource).toBe('template'); // the phrase library is hand-written
    expect(library[key]).toContain(ball.commentary);
  });

  it('I2 template fallback: no library line gives a template line labelled "template"', async () => {
    const { sim, store } = makeSim({
      commentaryFor: createCommentaryFor({ library: {}, rng: seededRng(2) }),
    });
    for (let i = 0; i < 30; i++) await sim.simulate('demo', 'step');
    expect(store.balls).toHaveLength(30);
    for (const b of store.balls) {
      expect(b.commentarySource).toBe('template');
      expect(b.commentaryOrigin).toBe('template');
      expect(b.commentary.length).toBeGreaterThan(0);
      expect(validateLine(b.commentary, { squadNames })).toEqual({ ok: true });
    }
  });

  it('I3 validator rejections: digit, number word and invented name', () => {
    const opts = { squadNames };
    expect(validateLine('He smashed 4 runs off that ball.', opts)).toEqual({ ok: false, reason: 'DIGIT' });
    expect(validateLine('A century is close, just Twenty to go.', opts)).toEqual({ ok: false, reason: 'NUMBER_WORD' });
    expect(validateLine('That is the third boundary today.', opts)).toEqual({ ok: false, reason: 'NUMBER_WORD' });
    expect(validateLine('Superb timing from Zorbo Quentin.', opts)).toEqual({ ok: false, reason: 'UNKNOWN_NAME' });
    expect(validateLine(`Lovely shot from ${squadNames[0]}.`, opts)).toEqual({ ok: true });
  });

  it('I4 120-character limit: 120 accepted, 121 rejected, all stored lines within limit', async () => {
    expect(validateLine('a'.repeat(120), { squadNames })).toEqual({ ok: true });
    expect(validateLine('a'.repeat(121), { squadNames })).toEqual({ ok: false, reason: 'TOO_LONG' });

    const { sim, store } = makeSim({ commentaryFor: createCommentaryFor({ rng: seededRng(9) }) });
    for (let i = 0; i < 60; i++) await sim.simulate('demo', 'step');
    for (const b of store.balls) expect(b.commentary.length).toBeLessThanOrEqual(120);
  });

  it('I5 source labelling: library, gemini and template appear on the stored ball and the ws message', async () => {
    const library = loadLibrary();

    // gemini: a validated pending line for seq 1 wins over the library
    const pending = new Map([[1, 'A fine delivery that keeps the batter honest.']]);
    const cf = createCommentaryFor({ library, pendingLines: pending, rng: seededRng(3) });
    const { sim, store } = makeSim({ commentaryFor: cf });
    await sim.simulate('demo', 'wicket'); // seq 1 -> gemini
    await sim.simulate('demo', 'wicket'); // seq 2 -> no pending line, library or template
    expect(store.balls[0].commentaryOrigin).toBe('gemini');
    expect(store.balls[0].commentary).toBe('A fine delivery that keeps the batter honest.');
    expect(['library', 'template']).toContain(store.balls[1].commentaryOrigin);

    const lib = makeSim({ commentaryFor: createCommentaryFor({ library, rng: seededRng(4) }) });
    await lib.sim.simulate('demo', 'wicket');
    const tpl = makeSim({ commentaryFor: createCommentaryFor({ library: {}, rng: seededRng(4) }) });
    await tpl.sim.simulate('demo', 'wicket');

    const stored = { library: lib.store.balls[0], gemini: store.balls[0], template: tpl.store.balls[0] };
    // Stored origin is exact; the contract value is 'ai' for library and Gemini lines.
    const contract = { library: 'template', gemini: 'ai', template: 'template' };
    for (const [origin, ball] of Object.entries(stored)) {
      expect(ball.commentaryOrigin).toBe(origin);
      expect(ball.commentarySource).toBe(contract[origin]);
      const msg = buildBallMessage(ball);
      expect(msg.commentarySource).toBe(contract[origin]);
      expect(msg.commentary).toBe(ball.commentary);
    }
  });

  it('I5b broadcast within 200 ms of the delivery tick with the real pipeline and no network wait', async () => {
    const scheduled = [];
    const timers = {
      setTimeout: (fn) => {
        scheduled.push(fn);
        return scheduled.length;
      },
      clearTimeout: () => {},
    };
    const events = [];
    const { sim, store } = makeSim({
      commentaryFor: createCommentaryFor({ rng: seededRng(6) }),
      timers,
      broadcast: (matchId, record) => events.push({ at: performance.now(), record }),
    });
    await sim.start(); // schedules the first tick
    expect(scheduled).toHaveLength(1);

    const tickAt = performance.now();
    await scheduled[0](); // fire the delivery tick
    expect(events).toHaveLength(1);
    expect(events[0].at - tickAt).toBeLessThan(200);

    const rec = events[0].record;
    expect(rec.commentary.length).toBeGreaterThan(0);
    expect(['ai', 'template']).toContain(rec.commentarySource);
    expect(store.balls[0].seq).toBe(rec.seq);
    sim.stop();
  });
});
