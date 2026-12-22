/** Fictional demo teams (Req 3.12). */
import { createInningsState } from '../engine/state.js';

const ids = (prefix, from, to) => {
  const out = [];
  for (let i = from; i <= to; i++) out.push(`${prefix}${i}`);
  return out;
};

export const FALCONS = Object.freeze({
  name: 'Hyderabad Falcons',
  players: Object.freeze(ids('f', 1, 11)),
  bowlers: Object.freeze(ids('f', 7, 11)),
});

export const CHARGERS = Object.freeze({
  name: 'Coastal Chargers',
  players: Object.freeze(ids('c', 1, 11)),
  bowlers: Object.freeze(ids('c', 7, 11)),
});

/** Five bowlers rotate, 4 overs each (engine caps a bowler at 24 legal balls). */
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
