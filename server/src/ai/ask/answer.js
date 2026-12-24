// Fixed answer templates (Req 13.5 to 13.9, 13.14). Only template text and
// stored data appear in answers; Gemini text never does.
import { INTENT_NAMES } from './intents.js';

export const INTENT_LABELS = Object.freeze({
  CURRENT_SCORE: 'the current score',
  RUN_RATE: 'the run rate',
  REQUIRED_RATE: 'the required run rate',
  LAST_WICKET: 'the last wicket',
  TOP_SCORER: 'the top scorer',
  PLAYER_RUNS: "a player's runs",
  PLAYER_BOUNDARIES: "a player's fours and sixes",
  PLAYER_WICKETS: "a player's wickets",
  BOWLER_FIGURES: "a bowler's figures",
  BEST_BOWLER: 'the best bowler',
  BOUNDARY_COUNT: 'boundary counts',
  EXTRAS_TOTAL: 'extras',
  LAST_OVER: 'the last over',
  PARTNERSHIP: 'the current partnership',
});

/** Spec section 10b: the one sentence every unsupported question gets first. */
export const UNSUPPORTED = "I can only answer from this match's ball-by-ball data.";

const response = (answer, intent, grounded, evidence) => ({ answer, intent, grounded, evidence });

export function refusalUnknown() {
  const list = INTENT_NAMES.map((n) => INTENT_LABELS[n]).join(', ');
  return response(`${UNSUPPORTED} Try asking about: ${list}.`, null, false, []);
}

export function refusalForecast() {
  return response('Only data from the current match is supported, so I cannot predict future results or answer questions about other matches.', null, false, []);
}

/**
 * The question named someone who is not in either squad. `name` is the user's own text,
 * cleaned to letters, spaces, dots and apostrophes; anything else gives the generic reply.
 */
export function refusalUnknownPlayer(name) {
  const clean = typeof name === 'string' ? name.replace(/[^\p{L} .'-]/gu, '').trim().slice(0, 30) : '';
  const who = clean.length >= 2 ? clean : 'That player';
  return response(`${who} is not playing in this match. ${UNSUPPORTED}`, null, false, []);
}

export function noMatchData(intent = null) {
  return response('There is no match data yet. Ask again once the first ball has been bowled.', intent, false, []);
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * names: (id) => display name (falls back to the id). facts: runQuery result.
 */
export function buildAnswer(intent, facts, names = (id) => id) {
  const name = intent.intent;
  if (facts.empty) return noMatchData(name);
  const ev = facts.evidence ?? [];
  // Grounded only when stored balls support the answer (Req 13.6, 13.14): a query that found nothing has no evidence.
  const ok = (text) => response(text, name, ev.length > 0, ev);
  switch (name) {
    case 'CURRENT_SCORE': {
      const s = facts.score;
      let t = `Innings ${facts.innings}: ${s.runs}/${s.wickets} after ${s.overs} overs.`;
      if (s.target != null) t += ` Target is ${s.target}.`;
      return ok(t);
    }
    case 'RUN_RATE':
      return ok(`The run rate is ${Number(facts.score.runRate).toFixed(2)} after ${facts.score.overs} overs in innings ${facts.innings}.`);
    case 'LAST_WICKET':
      if (!facts.found) return ok('No wicket has fallen yet.');
      return ok(`${names(facts.batter)} was out (${facts.dismissal}) bowled by ${names(facts.bowler)} at ${facts.score.runs}/${facts.score.wickets} in over ${facts.over}.`);
    case 'TOP_SCORER':
      if (!facts.found) return ok(`No runs have been scored yet in innings ${facts.innings}.`);
      return ok(`The top scorer in innings ${facts.innings} is ${names(facts.playerId)} with ${plural(facts.runs, 'run', 'runs')}.`);
    case 'PLAYER_RUNS':
      return ok(`${names(facts.playerId)} has scored ${plural(facts.runs, 'run', 'runs')} from ${plural(facts.balls, 'ball', 'balls')}.`);
    case 'PLAYER_WICKETS':
      return ok(`${names(facts.playerId)} has taken ${plural(facts.wickets, 'wicket', 'wickets')}.`);
    case 'BEST_BOWLER':
      if (!facts.found) return ok(`No wickets have fallen yet in innings ${facts.innings}.`);
      return ok(`The best bowler in innings ${facts.innings} is ${names(facts.playerId)} with ${plural(facts.wickets, 'wicket', 'wickets')}.`);
    case 'REQUIRED_RATE':
      if (!facts.chasing) return ok('There is no chase yet: the side batting first has no target.');
      if (facts.rate == null) return ok(`The innings is over with ${plural(facts.need, 'run', 'runs')} still needed.`);
      return ok(`Required run rate is ${facts.rate.toFixed(2)}: ${plural(facts.need, 'run', 'runs')} needed from ${plural(facts.ballsLeft, 'ball', 'balls')}.`);
    case 'PLAYER_BOUNDARIES': {
      const label = { four: ['four', 'fours'], six: ['six', 'sixes'], both: ['boundary', 'boundaries'] }[facts.type];
      return ok(`${names(facts.playerId)} has hit ${plural(facts.count, label[0], label[1])}.`);
    }
    case 'BOWLER_FIGURES':
      if (!facts.bowled) return ok(`${names(facts.playerId)} has not bowled yet.`);
      return ok(`${names(facts.playerId)} has bowled ${facts.overs} overs, conceding ${plural(facts.runs, 'run', 'runs')} for ${plural(facts.wickets, 'wicket', 'wickets')}.`);
    case 'PARTNERSHIP':
      if (!facts.found) return ok('A wicket has just fallen, so the new partnership has not started yet.');
      return ok(`${names(facts.batters[0])} and ${names(facts.batters[1])} have added ${plural(facts.runs, 'run', 'runs')} from ${plural(facts.balls, 'ball', 'balls')}.`);
    case 'BOUNDARY_COUNT': {
      const label = { four: 'fours', six: 'sixes', both: 'boundaries (fours and sixes)' }[facts.type];
      return ok(`There have been ${facts.count} ${label} in this match.`);
    }
    case 'EXTRAS_TOTAL':
      return ok(`Extras total ${plural(facts.total, 'run', 'runs')} in this match.`);
    case 'LAST_OVER':
      if (!facts.found) return ok('No over has been completed yet.');
      return ok(`Over ${facts.over} went for ${plural(facts.runs, 'run', 'runs')} with ${plural(facts.wickets, 'wicket', 'wickets')}.`);
    default:
      return refusalUnknown();
  }
}
