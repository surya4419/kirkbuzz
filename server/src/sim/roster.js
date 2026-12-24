/**
 * Fictional demo squads (spec section 23). Single source of truth for player
 * ids, names and kinds: the seed, the simulator, commentary and Ask all read it.
 * Batting order as listed; the last five of each side bowl, in listed order.
 */
import { createInningsState } from '../engine/state.js';

const squad = (prefix, rows) =>
  Object.freeze(rows.map(([name, kind], i) => Object.freeze({ id: `${prefix}${i + 1}`, name, kind, order: i + 1 })));

export const FALCONS_SQUAD = squad('f', [
  ['R. Varma', 'batter'],
  ['S. Iyer', 'batter'],
  ['M. Qureshi', 'batter'],
  ['T. Reddy', 'batter'],
  ['V. Chauhan', 'wicketkeeper'],
  ['N. Kulkarni', 'batter'],
  ['B. Joseph', 'bowler'],
  ['L. Pillai', 'bowler'],
  ['G. Sandhu', 'bowler'],
  ['I. Ansari', 'bowler'],
  ['E. Rao', 'bowler'],
]);

export const CHARGERS_SQUAD = squad('c', [
  ['A. Menon', 'batter'],
  ['J. Fernandes', 'batter'],
  ['P. Nair', 'batter'],
  ['H. Gill', 'batter'],
  ['D. Bose', 'wicketkeeper'],
  ['Y. Rathore', 'batter'],
  ['K. Das', 'bowler'],
  ['F. Sheikh', 'bowler'],
  ['O. Thomas', 'bowler'],
  ['U. Shetty', 'bowler'],
  ['C. Banerjee', 'bowler'],
]);

const team = (name, players) =>
  Object.freeze({
    name,
    players: Object.freeze(players.map((p) => p.id)),
    bowlers: Object.freeze(players.filter((p) => p.kind === 'bowler').map((p) => p.id)),
  });

export const FALCONS = team('Hyderabad Falcons', FALCONS_SQUAD);
export const CHARGERS = team('Coastal Chargers', CHARGERS_SQUAD);

export const FALCON_NAMES = Object.freeze(FALCONS_SQUAD.map((p) => p.name));
export const CHARGER_NAMES = Object.freeze(CHARGERS_SQUAD.map((p) => p.name));

/** Player id (f1..f11, c1..c11) -> display name. */
export function playerNameMap() {
  const names = new Map();
  for (const p of [...FALCONS_SQUAD, ...CHARGERS_SQUAD]) names.set(p.id, p.name);
  return names;
}

/** Falcons bat first. Five bowlers rotate, 4 overs each (engine caps a bowler at 24 legal balls). */
export function newInningsState(innings, target = null) {
  const falconsBat = innings === 1;
  const bat = falconsBat ? FALCONS : CHARGERS;
  const bowl = falconsBat ? CHARGERS : FALCONS;
  return createInningsState({
    innings,
    battingTeam: bat.name,
    bowlingTeam: bowl.name,
    battingOrder: [...bat.players],
    bowlerIds: [...bowl.bowlers],
    target,
  });
}
