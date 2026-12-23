// Generates server/src/ai/library.json. Run: npm run build:library
// Phrase pools are hand-written; each (batter, bowler, outcome) key gets three distinct lines
// chosen by a stable hash, so the file is deterministic. No digits or number words.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FALCONS, CHARGERS } from '../server/src/sim/roster.js';
import { FALCON_NAMES, CHARGER_NAMES } from '../server/src/models/seed.js';
import { TEMPLATE_KINDS } from '../server/src/ai/templates.js';

const P = {
  dot: [
    '{b} watches it carefully and {w} gets a dot.',
    'Solid forward defence from {b}, nothing on offer from {w}.',
    '{w} hits the deck hard and {b} lets it go through to the keeper.',
    'Tight line from {w}, and {b} cannot get it off the square.',
    'Good length, good line. {b} blocks it dead.',
    '{b} leaves alone, and {w} is quietly pleased with that ball.',
    'Played and missed! {w} had {b} groping outside off.',
    'A probing delivery from {w}, {b} gets behind it and defends.',
  ],
  single: [
    '{b} works it into the leg side for a quick single.',
    'Dabbed down down to the fine leg area by {b}, and they steal a single off {w}.',
    '{b} pushes to mid off and sets off. Single taken.',
    'Nudged to the on side, an easy single for {b}.',
    '{w} drags it short, {b} pulls for a single.',
    'Soft hands from {b}, the ball trickles away and they cross for a single.',
    '{b} rotates the strike with a calm single off {w}.',
    'Clipped off the pads, {b} jogs through for a single.',
  ],
  two: [
    '{b} finds the gap and they come back for a comfortable couple.',
    'Pushed into the deep by {b}, good running and a couple off {w}.',
    '{b} places it wide of the fielder and they run a sharp couple.',
    'Driven on the up, the fielder cuts it off but {b} gets a couple.',
    'Flicked off the hips by {b}, they turn and get back for a couple.',
    '{w} errs on the pads and {b} picks up a couple.',
    'Hard running between the wickets, {b} gets a couple.',
    'Cut away square by {b}, and the fielder is slow, so a couple it is.',
  ],
  three: [
    '{b} strokes it into the gap and they hustle hard for a triple.',
    'The outfield is slow and {b} just misses the rope, they run a triple.',
    'Superb placement from {b} off {w}, and they sprint a triple.',
    'Chased down inches from the rope, {b} and partner take a triple.',
    'Driven through the covers by {b}, the fielder dives but cannot stop a triple.',
    '{b} pierces the field, tired legs but they scamper a triple.',
    'Great awareness from {b}, and they push hard for a triple.',
    'The fielder slips on the boundary and {b} gets a triple off {w}.',
  ],
  four: [
    'BOUNDARY! {b} drives {w} through the covers with a lovely stroke.',
    'Cracked away by {b}, and the ball races to the rope.',
    'Short from {w} and {b} pulls it fiercely to the boundary.',
    'BOUNDARY! {b} leans into the drive and the fielder has no chance.',
    'Lovely timing from {b}, it was a pleasure to watch that cover drive.',
    'Edged but safe! It flies past slip and runs away to the rope.',
    '{b} punishes a loose ball from {w}, and that is another boundary.',
    'Glorious cut shot from {b}, and the ball is gone to the fence.',
  ],
  six: [
    'HUGE! {b} launches {w} high over long on!',
    'Massive hit from {b}, and that is into the crowd!',
    'MAXIMUM! {b} clears the rope with ease off {w}.',
    '{b} stands tall and slams it over midwicket and into the stands.',
    'Down the ground it goes! {b} sends {w} into the stands.',
    'What a strike! {b} connects perfectly and it sails out of the ground.',
    '{w} gets tonked by {b}, and the ball is lost in the night sky.',
    'Slog sweep from {b}, and it clears the boundary comfortably.',
  ],
  bowled: [
    'BOWLED! {w} crashes through the gate and {b} is gone!',
    'Timber! {w} knocks over the stumps and {b} has to walk.',
    '{b} misses a straight ball and {w} hits the top of off stump.',
    'Clean bowled! {w} is thrilled as the stumps go cartwheeling.',
    'Yorker from {w}, {b} is late on it and the middle stump is flattened.',
    'Beaten by the swing! {b} is bowled by a beauty from {w}.',
    'Through the defence it goes, and {b} is bowled by {w}.',
    'The off stump is knocked back, and {w} has the breakthrough over {b}.',
  ],
  caught: [
    'OUT! {b} skies it and the fielder takes a good catch off {w}.',
    'Caught! {b} tries to go big off {w} but finds the fielder.',
    'Gone! {b} top edges it and the keeper settles under it.',
    '{w} strikes! {b} holes out to the deep and has to depart.',
    'Straight down the throat of the fielder, and {b} is caught.',
    'Brilliant catch! {b} is dismissed off {w} and the crowd goes quiet.',
    'Mistimed by {b}, and the ball loops up to the fielder for a simple catch.',
    '{b} chases a wide delivery from {w} and is caught behind.',
  ],
  lbw: [
    'LBW! {w} hits {b} on the pads and the finger goes up.',
    'Plumb in front! {b} is trapped by {w}.',
    '{b} is caught on the crease and given out leg before.',
    'Big appeal, and the umpire raises the finger. {b} is gone lbw to {w}.',
    'Pinned on the back pad, {b} looks unhappy but has to walk off.',
    'Full and straight from {w}, and {b} misses it. Out lbw!',
    '{b} tries to flick and is trapped in front by {w}.',
    'The review is lost, and {b} is out lbw off {w}.',
  ],
  stumped: [
    'STUMPED! {b} steps out and the keeper whips off the bails!',
    'Lightning work behind the stumps, and {b} is stumped off {w}.',
    '{b} misses the big heave and is stumped.',
    'Beaten in the flight by {w}, and {b} is out of the crease. Stumped!',
    'The keeper gathers and removes the bails. {b} is gone.',
    'Down the track goes {b}, and {w} has done the trick. Stumped!',
    'Quick hands from the keeper, and {b} is short of the crease.',
    'Good tossed up delivery from {w}, {b} is stumped by a mile.',
  ],
  hitwicket: [
    'Oh dear! {b} dislodges the bails with the bat and is out hit wicket.',
    'Hit wicket! {b} backs away and clips the stumps off {w}.',
    'Unlucky for {b}, who steps on the stumps and has to go.',
    '{b} loses balance while playing the shot and knocks off the bails. Hit wicket!',
    'A rare dismissal as {b} is out hit wicket off {w}.',
    'The back foot goes onto the stumps, and {b} is gone.',
    '{w} gets a gift as {b} disturbs the bails.',
    'Bizarre! {b} brushes the stumps with the bat and is out.',
  ],
  runout: [
    'RUN OUT! {b} is short of the crease after a mix up.',
    'Direct hit! {b} has to go after a terrible call.',
    'Brilliant fielding and {b} is run out at the striker end.',
    'Oh no, a mix up in the middle and {b} is caught short.',
    'A swift pickup and a flat throw, and {b} is run out.',
    'Hesitation costs {b}, who is run out by a good distance.',
    'Dropped at the crease, and the fielder does not miss. {b} is gone.',
    'Excellent relay and {b} is run out off the bowling of {w}.',
  ],
  wide: [
    'Wide! {w} strays down the leg side.',
    '{w} sprays it far outside off, and the umpire stretches the arms for a wide.',
    'Too short and too wide from {w}, and {b} leaves it alone.',
    'Wide ball. {w} loses the line there.',
    'The ball slides down leg and the keeper cannot reach it. Wide.',
    '{w} is spraying it around, and that is a wide.',
    'Down the leg side again from {w}, an extra for the batting side.',
    '{b} shuffles across and the umpire calls a wide.',
  ],
  noball: [
    'No ball! {w} oversteps and {b} gets a free hit.',
    'Front foot over the line from {w}, and that is a no ball.',
    'Oh dear, {w} has overstepped. Free hit coming up for {b}.',
    'No ball called by the umpire, and {w} is not happy with that.',
    '{b} is bowled but it is a no ball! A lucky escape.',
    'A costly overstep from {w}, and {b} has a life.',
    'No ball. {w} will have to bowl it again.',
    'Waist high full toss from {w}, and the umpire calls it a no ball.',
  ],
  bye: [
    'Byes! It goes past {b} and the keeper, and they run.',
    'The keeper misses it and they scramble some byes.',
    '{w} bowls a beauty, beats everyone and they sneak a bye.',
    'Missed by {b}, missed by the keeper, and the batters run.',
    'Extras! A bye as it passes through to the fine leg area.',
    'Down the leg side off {w}, {b} lets it go and they take a bye.',
    'It takes a bounce and beats the keeper, so byes.',
    'Fumble behind the stumps and a bye is taken.',
  ],
};

const LINES_PER_KEY = 3;

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

export function buildLibrary() {
  const names = {};
  FALCONS.players.forEach((id, i) => (names[id] = FALCON_NAMES[i]));
  CHARGERS.players.forEach((id, i) => (names[id] = CHARGER_NAMES[i]));
  const pairs = [
    ...FALCONS.players.flatMap((b) => CHARGERS.bowlers.map((w) => [b, w])),
    ...CHARGERS.players.flatMap((b) => FALCONS.bowlers.map((w) => [b, w])),
  ];
  const lib = {};
  for (const [b, w] of pairs) {
    for (const kind of TEMPLATE_KINDS) {
      const pool = P[kind];
      if (!pool) throw new Error(`No phrase pool for outcome kind ${kind}`);
      const start = hash(`${b}:${w}:${kind}`) % pool.length;
      const chosen = [0, 1, 2].map((i) => (start + i) % pool.length);
      lib[`${b}:${w}:${kind}`] = chosen.map((idx) =>
        pool[idx].replaceAll('{b}', names[b]).replaceAll('{w}', names[w]),
      );
    }
  }
  return { library: lib, names };
}

if (process.argv[1] && import.meta.url === new URL(`file:///${process.argv[1].replaceAll('\\', '/')}`).href) {
  const { library } = buildLibrary();
  const out = fileURLToPath(new URL('../server/src/ai/library.json', import.meta.url));
  writeFileSync(out, JSON.stringify(library, null, 1) + '\n');
  console.log(`Wrote ${Object.keys(library).length} keys to server/src/ai/library.json`);
}
