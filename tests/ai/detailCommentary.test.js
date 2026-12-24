// Detailed AI commentary (Groq): batching, viewer gating, guardrails and failure handling.
import { describe, it, expect, vi } from 'vitest';
import { createDetailCommentary, buildDetailPrompt, parseDetailReply, validDetail } from '../../server/src/ai/detailCommentary.js';
import { createGroqClient } from '../../server/src/ai/groqClient.js';
import { createBudget } from '../../server/src/ai/budget.js';
import { buildBallMessage } from '../../server/src/ws/messages.js';

const ball = (seq, extra = {}) => ({
  matchId: 'demo', seq, cycle: 1, innings: 1, over: 1, ball: 1, delivery: 1, legal: true,
  batter: 'R. Varma', nonStriker: 'S. Iyer', bowler: 'K. Das', runs: 1, extras: 0, extraType: null,
  totalRuns: 1, wicket: false, dismissal: null, score: { runs: seq, wickets: 0, overs: '0.1', runRate: 6, target: null },
  commentary: 'Varma works it away for one.', commentarySource: 'template', timestamp: new Date(0).toISOString(), ...extra,
});

function rig({ watching = true, reply, enabled = true, batchSize = 3 } = {}) {
  const calls = [];
  const groq = {
    enabled: () => enabled,
    generate: vi.fn(async (req) => {
      calls.push(req);
      return typeof reply === 'function' ? reply(req) : reply;
    }),
  };
  const sent = [];
  const saved = [];
  const d = createDetailCommentary({
    groq,
    presence: { someoneWatching: () => watching },
    batchSize,
    broadcastMessage: (id, m) => sent.push(m),
    saveDetail: async (id, seq, text) => saved.push({ seq, text }),
  });
  const feed = async (records) => {
    for (const r of records) d.hooks.afterBall({ matchId: 'demo', record: r });
    await new Promise((r) => setTimeout(r, 0));
  };
  return { d, groq, calls, sent, saved, feed };
}

const ok = (lines) => ({ ok: true, text: JSON.stringify({ lines }) });

describe('detailed commentary batches', () => {
  it('sends one request per batch of balls and pushes a commentary message per valid line', async () => {
    const records = [ball(1), ball(2), ball(3, { runs: 4, totalRuns: 4 })];
    const r = rig({
      reply: ok([
        { seq: 1, line: 'Varma drops it softly and calls Iyer through, smart cricket against Das.' },
        { seq: 2, line: 'Das goes fuller, Varma nudges it into the gap and they scamper across.' },
        { seq: 3, line: 'Varma leans into a gorgeous drive and it races away for four!' },
      ]),
    });
    await r.feed(records.slice(0, 2));
    expect(r.groq.generate).not.toHaveBeenCalled(); // under the batch size
    await r.feed(records.slice(2));
    expect(r.groq.generate).toHaveBeenCalledTimes(1);
    expect(r.sent.map((m) => [m.type, m.seq])).toEqual([['commentary', 1], ['commentary', 2], ['commentary', 3]]);
    expect(r.saved.map((s) => s.seq)).toEqual([1, 2, 3]);
    // The record (also held by the ring buffer) carries the line, so replays include it.
    expect(buildBallMessage(records[2]).aiCommentary).toMatch(/for four!$/);
  });

  it('the prompt carries only each ball\'s own names and outcome, never scores', () => {
    const p = buildDetailPrompt([ball(7, { runs: 6, totalRuns: 6 })]);
    expect(p).toContain('"seq":7');
    expect(p).toContain('"outcome":"six"');
    expect(p).toContain('R. Varma');
    expect(p).not.toMatch(/"score"|runRate|"runs":/);
  });

  it('drops lines with digits, number words, other players or the wrong boundary word', () => {
    const single = ball(1);
    expect(validDetail('Varma pushes it to cover and jogs through.', single)).toBe(true);
    expect(validDetail('Varma now has 31 runs.', single)).toBe(false); // digit
    expect(validDetail('That is his third single in a row.', single)).toBe(false); // number word
    expect(validDetail('Varma and Kohli run hard.', single)).toBe(false); // name not in this ball
    expect(validDetail('Varma clubs it for four.', single)).toBe(false); // not a four
    expect(validDetail('Varma clubs it for four!', ball(2, { runs: 4 }))).toBe(true);
    expect(validDetail('x'.repeat(241), single)).toBe(false); // too long
  });

  it('keeps the valid lines of a partly invalid reply and ignores unknown seqs', async () => {
    const r = rig({
      reply: ok([
        { seq: 1, line: 'Varma taps it down and steals a quick run.' },
        { seq: 2, line: 'Varma has 42 now.' },
        { seq: 99, line: 'Varma again.' },
      ]),
    });
    await r.feed([ball(1), ball(2), ball(3)]);
    expect(r.sent.map((m) => m.seq)).toEqual([1]);
  });

  it('makes no call while nobody is watching, and clears the queue', async () => {
    const r = rig({ watching: false, reply: ok([]) });
    await r.feed([ball(1), ball(2), ball(3)]);
    expect(r.groq.generate).not.toHaveBeenCalled();
    expect(r.d.pending('demo')).toBe(0);
  });

  it('makes no call without a Groq key', async () => {
    const r = rig({ enabled: false, reply: ok([]) });
    await r.feed([ball(1), ball(2), ball(3)]);
    expect(r.groq.generate).not.toHaveBeenCalled();
  });

  it('a failed, malformed or hanging reply pushes nothing and never throws into the delivery', async () => {
    for (const reply of [{ ok: false, reason: 'HTTP_500' }, { ok: true, text: 'not json' }]) {
      const r = rig({ reply });
      await r.feed([ball(1), ball(2), ball(3)]);
      expect(r.sent).toEqual([]);
    }
    const hang = rig({ reply: () => new Promise(() => {}) });
    const t = performance.now();
    hang.d.hooks.afterBall({ matchId: 'demo', record: ball(1) });
    hang.d.hooks.afterBall({ matchId: 'demo', record: ball(2) });
    hang.d.hooks.afterBall({ matchId: 'demo', record: ball(3) });
    expect(performance.now() - t).toBeLessThan(50); // the hook only queues
  });

  it('parses fenced or bare-array replies', () => {
    expect([...parseDetailReply('```json\n{"lines":[{"seq":1,"line":"a"}]}\n```')]).toEqual([[1, 'a']]);
    expect([...parseDetailReply('[{"seq":2,"line":"b"}]')]).toEqual([[2, 'b']]);
    expect(parseDetailReply('nope').size).toBe(0);
  });
});

describe('Groq client', () => {
  const budget = (cap) => createBudget({ cap, store: { get: async () => 0, inc: async () => {} } });

  it('is off without a key and never calls the transport', async () => {
    const transport = vi.fn();
    const c = createGroqClient({ getConfig: () => ({}), transport, log: () => {} });
    expect(c.enabled()).toBe(false);
    expect(await c.generate({ system: 's', prompt: 'p' })).toEqual({ ok: false, reason: 'NO_KEY' });
    expect(transport).not.toHaveBeenCalled();
  });

  it('stops at the daily cap', async () => {
    const transport = vi.fn(async () => '{}');
    const c = createGroqClient({ getConfig: () => ({ GROQ_API_KEY: 'k' }), transport, budget: budget(1), log: () => {} });
    expect((await c.generate({ system: 's', prompt: 'p' })).ok).toBe(true);
    expect(await c.generate({ system: 's', prompt: 'p' })).toEqual({ ok: false, reason: 'BUDGET' });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('pauses after a 429 until Retry-After has passed', async () => {
    let t = 0;
    const transport = vi.fn(async () => {
      const e = new Error('429');
      e.status = 429;
      e.retryAfterSec = 30;
      throw e;
    });
    const c = createGroqClient({ getConfig: () => ({ GROQ_API_KEY: 'k' }), transport, now: () => t, log: () => {} });
    expect(await c.generate({ system: 's', prompt: 'p' })).toEqual({ ok: false, reason: 'HTTP_429' });
    t = 29_000;
    expect(await c.generate({ system: 's', prompt: 'p' })).toEqual({ ok: false, reason: 'PAUSED' });
    t = 31_000;
    await c.generate({ system: 's', prompt: 'p' });
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('times out a hanging call', async () => {
    const transport = ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
    const c = createGroqClient({ getConfig: () => ({ GROQ_API_KEY: 'k' }), transport, timeoutMs: 20, log: () => {} });
    expect(await c.generate({ system: 's', prompt: 'p' })).toEqual({ ok: false, reason: 'TIMEOUT' });
  });
});
