// Live figures for the score block, computed from the balls of the current innings.
// Pure; follows the same rules as the server engine (spec section 6):
//   - a wide is not faced; every other delivery is
//   - byes and leg byes are not charged to the bowler; a run out is not his wicket
//   - strike changes on odd runs run (not the 1-run wide / no-ball penalty) and at over end

/** Runs the batters ran on this delivery (penalty run excluded). */
function runsRun(b) {
  if (b.extraType === 'wide') return Math.max(0, (b.extras ?? 1) - 1);
  if (b.extraType === 'bye' || b.extraType === 'legbye') return b.extras ?? 0;
  return b.runs ?? 0;
}

/** Balls of the newest ball's cycle and innings, in seq order. */
export function currentInningsBalls(balls) {
  const list = balls ?? [];
  const last = list[list.length - 1];
  if (!last) return [];
  return list.filter((b) => (b.cycle ?? null) === (last.cycle ?? null) && b.innings === last.innings);
}

/**
 * { batters: [{ name, runs, balls, onStrike }], bowler: { name, overs, maidens, runs, wickets } | null }
 * Batters are the two at the crease after the newest ball (one if a wicket just fell).
 */
export function liveFigures(balls) {
  const inn = currentInningsBalls(balls);
  if (inn.length === 0) return { batters: [], bowler: null };
  const bat = new Map();
  const bowl = new Map();
  const overs = new Map(); // `${bowler}:${over}` -> { legal, charged }
  for (const b of inn) {
    const t = bat.get(b.batter) ?? { runs: 0, balls: 0 };
    t.runs += b.runs ?? 0;
    if (b.extraType !== 'wide') t.balls += 1;
    bat.set(b.batter, t);
    const w = bowl.get(b.bowler) ?? { legal: 0, runs: 0, wickets: 0 };
    const charged = b.extraType === 'bye' || b.extraType === 'legbye' ? 0 : b.totalRuns ?? 0;
    if (b.legal) w.legal += 1;
    w.runs += charged;
    if (b.wicket && b.dismissal?.type !== 'runout') w.wickets += 1;
    bowl.set(b.bowler, w);
    const key = `${b.bowler}:${b.over}`;
    const o = overs.get(key) ?? { bowler: b.bowler, legal: 0, charged: 0 };
    if (b.legal) o.legal += 1;
    o.charged += charged;
    overs.set(key, o);
  }
  const last = inn[inn.length - 1];
  const overEnd = last.legal && last.ball === 6;
  const swapped = (runsRun(last) % 2 === 1) !== overEnd;
  const out = last.wicket ? last.dismissal?.player ?? last.batter : null;
  const striker = swapped ? last.nonStriker : last.batter;
  const pair = [last.batter, last.nonStriker].filter((n) => n && n !== out);
  const batters = pair.map((name) => ({ name, ...(bat.get(name) ?? { runs: 0, balls: 0 }), onStrike: name === striker }));
  const w = bowl.get(last.bowler);
  let maidens = 0;
  for (const o of overs.values()) if (o.bowler === last.bowler && o.legal === 6 && o.charged === 0) maidens += 1;
  const bowler = w
    ? { name: last.bowler, overs: `${Math.floor(w.legal / 6)}.${w.legal % 6}`, maidens, runs: w.runs, wickets: w.wickets }
    : null;
  return { batters, bowler };
}

/** Runs needed and balls left in a chase, or null when not chasing. */
export function chaseInfo(score) {
  if (!score || score.target == null) return null;
  const [o, b] = String(score.overs).split('.').map(Number);
  const ballsLeft = Math.max(0, 120 - (o * 6 + (b || 0)));
  return { need: Math.max(0, score.target - score.runs), ballsLeft };
}
