// Innings summaries for the Summary tab: every innings is kept, newest first, and an
// innings that ended before a restart is rebuilt from the stored balls (template, no AI).
import { describe, it, expect } from 'vitest';
import { createSummaryService } from '../../server/src/ai/summary.js';
import { applyBall } from '../../server/src/engine/applyBall.js';
import { newInningsState, playerNameMap } from '../../server/src/sim/roster.js';
import { toBallRecord } from '../../server/src/sim/record.js';
import { mergeSummaries } from '../../web/src/components/askHelpers.js';

const names = playerNameMap();

/** A full first innings (120 legal balls of singles and fours) stored as the simulator stores it. */
function inningsBalls(cycle, startSeq) {
  let s = newInningsState(1);
  const rows = [];
  while (s.status !== 'ended') {
    const r = applyBall(s, { type: 'runs', runs: rows.length % 5 === 0 ? 4 : 1 });
    s = r.state;
    rows.push(toBallRecord({ matchId: 'demo', seq: startSeq + rows.length, cycle, ball: r.ball, names, timestamp: 0 }));
  }
  return rows;
}

describe('summaries list', () => {
  it('keeps one summary per cycle and innings, newest first', async () => {
    const svc = createSummaryService({ store: { lastBalls: async () => [] } });
    svc.remember({ type: 'summary', matchId: 'demo', cycle: 3, innings: 1, text: 'a', highlights: ['a', 'b', 'c'] });
    svc.remember({ type: 'summary', matchId: 'demo', cycle: 3, innings: 2, text: 'b', highlights: ['a', 'b', 'c'] });
    svc.remember({ type: 'summary', matchId: 'demo', cycle: 2, innings: 2, text: 'c', highlights: ['a', 'b', 'c'] });
    const list = await svc.list('demo');
    expect(list.map((x) => `${x.cycle}:${x.innings}`)).toEqual(['3:2', '3:1', '2:2']);
    expect(svc.latest('demo').innings).toBe(2);
  });

  it('rebuilds a finished innings from the stored balls after a restart, with no AI call', async () => {
    const balls = inningsBalls(7, 1);
    let aiCalls = 0;
    const svc = createSummaryService({
      store: { lastBalls: async () => balls },
      gemini: { generate: async () => ((aiCalls += 1), { ok: false }) },
      presence: { someoneWatching: () => true },
      names,
    });
    const [s] = await svc.list('demo', { cycle: 7, ended: [1] });
    expect(aiCalls).toBe(0);
    expect(s).toMatchObject({ cycle: 7, innings: 1, source: 'template' });
    expect(s.highlights).toHaveLength(3);
    const total = balls.at(-1).score;
    expect(s.highlights[0]).toBe(`Innings 1 finished on ${total.runs}/${total.wickets} after ${total.overs} overs.`);
    // Asking again reuses it instead of rebuilding.
    expect(await svc.list('demo', { cycle: 7, ended: [1] })).toEqual([s]);
  });

  it('client merge: dedupes by cycle and innings, newest first, a later version replaces an earlier one', () => {
    const t = (cycle, innings, source = 'template') => ({ matchId: 'demo', cycle, innings, text: `${cycle}:${innings}`, highlights: [], source });
    let list = mergeSummaries([], [t(4, 1), t(3, 2)]);
    list = mergeSummaries(list, t(4, 2));
    list = mergeSummaries(list, { summary: t(4, 1, 'gemini') }); // GET /summary body shape
    expect(list.map((x) => `${x.cycle}:${x.innings}:${x.source}`)).toEqual(['4:2:template', '4:1:gemini', '3:2:template']);
  });
});
