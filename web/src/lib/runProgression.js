/**
 * Cumulative runs after each completed over of one innings in one cycle.
 * An over is completed when its sixth legal ball is present. Over numbers are 1-based.
 * Runs include extras (totalRuns). Balls are deduped by seq and ordered by seq.
 * @returns {{ over: number, runs: number }[]}
 */
export function runProgression(balls, { cycle, innings } = {}) {
  const bySeq = new Map();
  for (const b of balls ?? []) {
    if (!b || b.innings !== innings) continue;
    if (cycle != null && (b.cycle ?? null) !== cycle) continue;
    if (!bySeq.has(b.seq)) bySeq.set(b.seq, b);
  }
  const sorted = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  const perOver = new Map();
  for (const b of sorted) {
    const e = perOver.get(b.over) ?? { runs: 0, legal: 0 };
    e.runs += b.totalRuns ?? 0;
    if (b.legal !== false) e.legal += 1;
    perOver.set(b.over, e);
  }
  const out = [];
  let cum = 0;
  for (const over of [...perOver.keys()].sort((a, b) => a - b)) {
    const e = perOver.get(over);
    cum += e.runs;
    if (e.legal >= 6) out.push({ over, runs: cum });
  }
  return out;
}

/**
 * Runs and wickets in each over of one innings in one cycle (the over in progress included).
 * Over numbers are 1-based. Balls are deduped by seq.
 * @returns {{ over: number, runs: number, wickets: number, complete: boolean }[]}
 */
export function perOver(balls, { cycle, innings } = {}) {
  const seen = new Set();
  const m = new Map();
  for (const b of balls ?? []) {
    if (!b || b.innings !== innings || seen.has(b.seq)) continue;
    if (cycle != null && (b.cycle ?? null) !== cycle) continue;
    seen.add(b.seq);
    const e = m.get(b.over) ?? { over: b.over, runs: 0, wickets: 0, legal: 0 };
    e.runs += b.totalRuns ?? 0;
    if (b.wicket) e.wickets += 1;
    if (b.legal !== false) e.legal += 1;
    m.set(b.over, e);
  }
  return [...m.values()]
    .sort((a, b) => a.over - b.over)
    .map(({ over, runs, wickets, legal }) => ({ over, runs, wickets, complete: legal >= 6 }));
}

/** Cumulative runs after every over so far (the over in progress included), starting at over 0. */
export function wormSeries(balls, opts) {
  const out = [{ over: 0, runs: 0 }];
  let cum = 0;
  for (const o of perOver(balls, opts)) {
    cum += o.runs;
    out.push({ over: o.over, runs: cum, wickets: o.wickets });
  }
  return out;
}
