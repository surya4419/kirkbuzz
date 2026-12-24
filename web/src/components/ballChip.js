// Pure helpers for ball chips and the Over_Tape (Requirements 15.3, 16.6). No DOM access.

export const CHIP_LABELS = ['0', '1', '2', '3', '4', '6', 'W', 'Wd', 'Nb', 'B', 'Lb'];

const RUN_WORDS = ['no run', 'one run', 'two runs', 'three runs', 'four runs', 'five runs', 'six runs'];

/** Outcome kind of a ball: wicket, wide, noball, bye, legbye, six, four, runs or dot. */
export function chipKind(ball) {
  if (ball.wicket) return 'wicket';
  if (ball.extraType === 'wide') return 'wide';
  if (ball.extraType === 'noball') return 'noball';
  if (ball.extraType === 'bye') return 'bye';
  if (ball.extraType === 'legbye') return 'legbye';
  const r = ball.runs ?? 0;
  if (r === 6) return 'six';
  if (r === 4) return 'four';
  return r === 0 ? 'dot' : 'runs';
}

/** Visible text label: 0, 1-3, 4, 6, W, Wd, Nb, B or Lb. */
export function chipLabel(ball) {
  switch (chipKind(ball)) {
    case 'wicket':
      return 'W';
    case 'wide':
      return 'Wd';
    case 'noball':
      return 'Nb';
    case 'bye':
      return 'B';
    case 'legbye':
      return 'Lb';
    default:
      return String(ball.runs ?? 0);
  }
}

/**
 * Over and ball position as text, for example "6.2": completed overs, then the legal ball
 * number in the current over. `over` is 1-based, so the second ball of over 7 is "6.2".
 */
export function chipPosition(ball) {
  return `${ball.over - 1}.${ball.ball}`;
}

/** Screen reader text, for example "Over 6.2, four runs" or "Over 6.2, wicket, caught". */
export function chipAriaLabel(ball) {
  const pos = `Over ${chipPosition(ball)}`;
  switch (chipKind(ball)) {
    case 'wicket': {
      const d = typeof ball.dismissal === 'string' ? ball.dismissal : ball.dismissal?.type;
      return d ? `${pos}, wicket, ${String(d).replace(/_/g, ' ')}` : `${pos}, wicket`;
    }
    case 'wide':
      return `${pos}, wide`;
    case 'noball':
      return `${pos}, no ball`;
    case 'bye':
      return `${pos}, byes`;
    case 'legbye':
      return `${pos}, leg byes`;
    default: {
      const r = ball.runs ?? 0;
      return `${pos}, ${RUN_WORDS[r] ?? `${r} runs`}`;
    }
  }
}

/**
 * Balls of the current over, in delivery order: those sharing the innings and over index of the
 * newest ball. Empty when there are no balls. A new over's first ball replaces the tape.
 */
export function currentOverBalls(balls) {
  if (!Array.isArray(balls) || balls.length === 0) return [];
  const last = balls[balls.length - 1];
  // Cycle too: a replayed match repeats the same innings/over numbers in a later cycle.
  const cycle = last.cycle ?? null;
  return balls
    .filter((b) => (b.cycle ?? null) === cycle && b.innings === last.innings && b.over === last.over)
    .sort((a, b) => a.seq - b.seq);
}
