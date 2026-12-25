// Template commentary fallback (Req 12.2, 12.5). Lines never contain digits or number words.

const pick = (rng, arr) => arr[Math.min(arr.length - 1, Math.floor(rng() * arr.length))];

const T = {
  dot: [
    '{b} defends it solidly back to {w}.',
    'Dot ball. {w} keeps it tight and {b} cannot get it away.',
    '{b} plays and misses as {w} finds a good length.',
    'Beaten! {w} beats the outside edge of {b}.',
  ],
  single: [
    '{b} nudges it into the gap for a quick single.',
    'Worked away off {w} by {b}, just a single.',
    '{b} pushes it to the fielder and scampers a single.',
  ],
  two: [
    '{b} places it nicely and comes back for the extra run off {w}.',
    'Good running from {b}, a couple of runs off {w}.',
    '{b} finds the gap and they run hard to get a couple.',
  ],
  three: [
    '{b} drives into the deep and they hustle back for a triple.',
    'Great running! {b} keeps the legs moving off {w} and they take a triple.',
    '{b} finds the gap off {w} and they sprint hard for a triple.',
  ],
  four: [
    'BOUNDARY! {b} times it beautifully through the covers off {w}.',
    'That races away to the boundary! Lovely shot from {b}.',
    '{b} punishes a loose delivery from {w} and it crosses the rope.',
  ],
  six: [
    'MAXIMUM! {b} launches {w} high over the boundary!',
    'Huge hit from {b}, that is out of the ground!',
    '{b} swings hard and sends it into the stands off {w}!',
  ],
  bowled: [
    'BOWLED! {w} crashes through the defence of {b}!',
    '{b} is cleaned up by {w}, the stumps are shattered!',
  ],
  caught: [
    'OUT! {b} holes out and {w} gets the breakthrough!',
    'Caught! {b} miscues it off {w} and the fielder takes it safely.',
  ],
  lbw: [
    'LBW! {w} traps {b} right in front of the stumps!',
    '{b} is plumb in front, and the finger goes up for {w}.',
  ],
  stumped: [
    'STUMPED! {b} is out of the crease and the keeper whips off the bails!',
    'Quick work behind the stumps, {b} is stumped off {w}!',
  ],
  hitwicket: [
    'Oh no! {b} treads on the stumps and is out hit wicket!',
    'Hit wicket! {b} disturbs the bails off {w}.',
  ],
  runout: [
    'RUN OUT! Mix up in the middle and {b} has to walk back!',
    'Direct hit! {b} is short of the crease and gone.',
  ],
  wide: [
    'Wide! {w} strays down the leg side.',
    '{w} sprays it way outside the off stump, wide called.',
  ],
  noball: [
    'No ball! {w} oversteps and has to bowl that again to {b}.',
    '{w} has overstepped the line, no ball called.',
  ],
  bye: [
    'Byes! It beats {b} and the keeper, and they scamper through.',
    '{w} sneaks it past everyone and they pinch some byes.',
  ],
  legbye: [
    'Off the pad of {b} and they scamper through for leg byes.',
    '{w} finds the pad and the batters steal leg byes.',
  ],
};

export function kindOf(ball) {
  if (ball.wicket) return T[ball.dismissal] ? ball.dismissal : 'caught';
  if (ball.extraType === 'wide') return 'wide';
  if (ball.extraType === 'noball') return 'noball';
  if (ball.extraType === 'bye') return 'bye';
  if (ball.extraType === 'legbye') return 'legbye';
  const r = ball.runs ?? 0;
  if (r === 0) return 'dot';
  if (r === 1) return 'single';
  if (r === 2) return 'two';
  if (r === 3) return 'three';
  if (r === 4) return 'four';
  if (r >= 6) return 'six';
  return 'single'; // five runs are not produced by the engine
}

/** `names` is a map (object or Map) of player id to display name. */
export function templateLine(ball, names, rng) {
  const get = (id) => (names instanceof Map ? names.get(id) : names?.[id]);
  const b = get(ball.batter) ?? 'The batter';
  const w = get(ball.bowler) ?? 'the bowler';
  return pick(rng, T[kindOf(ball)]).replaceAll('{b}', b).replaceAll('{w}', w);
}

export const TEMPLATE_KINDS = Object.keys(T);
