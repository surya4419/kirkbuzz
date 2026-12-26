import { describe, expect, it } from 'vitest';
import data from '../../web/src/data/staticMatches.json';
import list from '../../web/src/data/staticMatchList.json';
import { resultText } from '../../server/src/sim/scorecard.js';
import { formatMatchDate, formText } from '../../web/src/screens/staticMatchHelpers.js';

describe('static finished and upcoming matches', () => {
  it('has 6 finished and 5 upcoming matches, and the list index matches the details', () => {
    expect(data.finished).toHaveLength(6);
    expect(data.upcoming).toHaveLength(5);
    expect(list.finished.map((m) => m.id)).toEqual(data.finished.map((m) => m.id));
    expect(list.upcoming.map((m) => m.id)).toEqual(data.upcoming.map((m) => m.id));
    for (const m of list.finished) expect(m.result).toBe(data.finished.find((d) => d.id === m.id).result);
  });

  it('every finished scorecard adds up to its balls and its result', () => {
    for (const m of data.finished) {
      expect(m.innings).toHaveLength(2);
      for (const inn of m.innings) {
        const balls = m.balls.filter((b) => b.innings === inn.innings);
        expect(balls.reduce((s, b) => s + b.totalRuns, 0)).toBe(inn.runs);
        expect(balls.filter((b) => b.wicket)).toHaveLength(inn.wickets);
        expect(inn.batting.reduce((s, b) => s + b.runs, 0) + inn.extras.total).toBe(inn.runs);
        expect(inn.status).toBe('ended');
      }
      expect(m.innings[1].target).toBe(m.innings[0].runs + 1);
      expect(m.result).toBe(resultText(m.innings));
    }
  });

  it('every upcoming match lists two probable XIs of 11', () => {
    for (const m of data.upcoming) {
      expect(m.teams.map((t) => t.name)).toEqual([m.teamA, m.teamB]);
      for (const t of m.teams) {
        expect(t.probableXI).toHaveLength(11);
        expect(t.probableXI.some((p) => p.name === t.captain)).toBe(true);
      }
    }
  });

  it('formats dates and form guides', () => {
    expect(formatMatchDate('2026-12-24')).toMatch(/24 Dec 2026/);
    expect(formText(['W', 'L'])).toBe('won, lost');
    expect(formText([])).toBe('no matches yet');
  });
});
