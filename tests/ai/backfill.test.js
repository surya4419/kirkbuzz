import { describe, it, expect } from 'vitest';
import { planBackfill, backfillLine } from '../../server/src/ai/backfill.js';
import { contractSource } from '../../server/src/sim/record.js';
import { loadLibrary } from '../../server/src/ai/commentary.js';
import { validateLine } from '../../server/src/ai/validator.js';
import { defaultPlayerNames } from '../../server/src/index.js';

const names = defaultPlayerNames();
const squadNames = [...names.values()];
const library = loadLibrary();

const ball = (seq, extra = {}) => ({
  _id: `id${seq}`, matchId: 'demo', seq, batterId: 'f1', bowlerId: 'c7', batter: 'R. Varma', bowler: 'K. Das', runs: 1, extras: 0, extraType: null,
  totalRuns: 1, wicket: false, legal: true, ...extra,
});

describe('I1-backfill', () => {
  it('plans updates only for balls without commentary, with valid lines and accurate source', () => {
    const balls = [ball(1, { commentary: '' }), ball(2), ball(3, { commentary: 'Already there.' }), ball(4, { runs: 4, totalRuns: 4, commentary: '' })];
    const { ops, skipped, invalid } = planBackfill(balls, { library, names });
    expect(skipped).toBe(1);
    expect(invalid).toBe(0);
    expect(ops).toHaveLength(3);
    for (const op of ops) {
      const { filter, update } = op.updateOne;
      expect(filter.$or).toEqual([{ commentary: '' }, { commentary: { $exists: false } }]);
      expect(Object.keys(update.$set).sort()).toEqual(['commentary', 'commentaryOrigin', 'commentarySource']);
      expect(['library', 'template']).toContain(update.$set.commentaryOrigin);
      // Library lines are AI-written (library.meta.json); template lines are not.
      expect(update.$set.commentarySource).toBe(contractSource(update.$set.commentaryOrigin));
      expect(validateLine(update.$set.commentary, { squadNames }).ok).toBe(true);
    }
  });

  it('is deterministic per matchId and seq', () => {
    const a = backfillLine(ball(7), { library, names });
    const b = backfillLine(ball(7), { library, names });
    expect(a).toEqual(b);
  });
});
