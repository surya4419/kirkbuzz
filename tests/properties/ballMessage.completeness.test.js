import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { buildBallMessage } from '../../server/src/ws/messages.js';

const TOP = ['type', 'seq', 'matchId', 'cycle', 'innings', 'over', 'ball', 'delivery', 'legal',
  'batter', 'nonStriker', 'bowler', 'runs', 'extras', 'extraType', 'totalRuns', 'wicket',
  'dismissal', 'score', 'commentary', 'commentarySource', 'timestamp'];
const SCORE = ['runs', 'wickets', 'overs', 'runRate', 'target'];

const ballArb = fc.record({
  seq: fc.nat(),
  matchId: fc.uuid(),
  cycle: fc.option(fc.nat(), { nil: undefined }),
  innings: fc.constantFrom(1, 2),
  over: fc.integer({ min: 1, max: 20 }),
  ball: fc.integer({ min: 1, max: 6 }),
  delivery: fc.integer({ min: 1, max: 12 }),
  legal: fc.boolean(),
  batter: fc.string({ minLength: 1 }),
  nonStriker: fc.string({ minLength: 1 }),
  bowler: fc.string({ minLength: 1 }),
  runs: fc.option(fc.integer({ min: 0, max: 6 }), { nil: undefined }),
  extras: fc.option(fc.integer({ min: 0, max: 5 }), { nil: undefined }),
  extraType: fc.option(fc.constantFrom('wide', 'noball', 'bye', 'legbye'), { nil: undefined }),
  totalRuns: fc.option(fc.integer({ min: 0, max: 7 }), { nil: undefined }),
  wicket: fc.boolean(),
  dismissal: fc.option(fc.constantFrom('bowled', 'caught', 'lbw', 'runout'), { nil: undefined }),
  score: fc.record({
    runs: fc.nat(300),
    wickets: fc.integer({ min: 0, max: 10 }),
    overs: fc.constantFrom('0.1', '5.3', '19.6'),
    runRate: fc.double({ min: 0, max: 36, noNaN: true }),
    target: fc.option(fc.nat(300), { nil: undefined }),
  }),
  commentary: fc.option(fc.string(), { nil: undefined }),
  commentarySource: fc.option(fc.constantFrom('library', 'gemini', 'template', 'bogus'), { nil: undefined }),
  timestamp: fc.option(fc.date({ noInvalidDate: true }), { nil: undefined }),
});

describe('Property 13: Ball message completeness', () => {
  it('Property 13: serialised ball message has every required field and a valid commentarySource', async () => {
    await fc.assert(
      fc.property(ballArb, (ball) => {
        const msg = JSON.parse(JSON.stringify(buildBallMessage(ball)));
        for (const k of TOP) expect(msg).toHaveProperty(k);
        for (const k of SCORE) expect(msg.score).toHaveProperty(k);
        expect(msg.type).toBe('ball');
        expect(['ai', 'template']).toContain(msg.commentarySource);
        expect(typeof msg.timestamp).toBe('string');
      }),
      { numRuns: 100 },
    );
  });
});
