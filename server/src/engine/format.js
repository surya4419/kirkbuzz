// Display helpers for the cricket engine (Req 2.6, 2.7).

/** Overs as `floor(legalBalls/6).(legalBalls%6)`, e.g. 22 -> '3.4'. */
export function formatOvers(legalBalls) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

/** Run rate `runs*6/legalBalls` to 2 decimals; '0.00' when no legal balls. */
export function runRate(runs, legalBalls) {
  return legalBalls > 0 ? ((runs * 6) / legalBalls).toFixed(2) : '0.00';
}
