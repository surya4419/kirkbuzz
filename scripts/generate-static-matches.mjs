/**
 * Builds web/src/data/staticMatches.json: the fixed "Finished" and "Upcoming"
 * matches shown on the match list. Only the live demo match is simulated at
 * runtime; these are played once here, with a seeded rng, through the same
 * engine and scorecard code as the live match, so every total, over and
 * dismissal adds up. Run: node scripts/generate-static-matches.mjs
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyBall } from '../server/src/engine/applyBall.js';
import { createInningsState } from '../server/src/engine/state.js';
import { createSeededRng } from '../server/src/lib/rng.js';
import { sampleOutcome } from '../server/src/sim/sampler.js';
import { toBallRecord } from '../server/src/sim/record.js';
import { toInnings, resultText } from '../server/src/sim/scorecard.js';
import { FALCONS_SQUAD, CHARGERS_SQUAD } from '../server/src/sim/roster.js';

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../web/src/data/staticMatches.json');
const OUT_LIST = resolve(dirname(OUT), 'staticMatchList.json');

// Fictional league. Falcons and Chargers reuse the live match squads.
const TEAMS = {
  falcons: {
    name: 'Hyderabad Falcons', short: 'HYF', home: 'Deccan Oval, Hyderabad', captain: 'R. Varma', coach: 'P. Raghavan',
    about: 'Top-order heavy side that likes to bat first and set a big total. Their spin pair controls the middle overs.',
    squad: FALCONS_SQUAD.map((p) => [p.name, p.kind]),
  },
  chargers: {
    name: 'Coastal Chargers', short: 'CCH', home: 'Harbour Park, Kochi', captain: 'A. Menon', coach: 'S. Mathew',
    about: 'Aggressive in the powerplay and strong at chasing. Pace-first attack led by K. Das.',
    squad: CHARGERS_SQUAD.map((p) => [p.name, p.kind]),
  },
  mariners: {
    name: 'Mumbai Mariners', short: 'MUM', home: 'Bayview Ground, Mumbai', captain: 'K. Shah', coach: 'D. Kamat',
    about: 'Experienced batting line-up with a deep lower order. Known for big finishes in the last five overs.',
    squad: [['K. Shah', 'batter'], ['A. Desai', 'batter'], ['R. Pawar', 'batter'], ['N. Mehta', 'batter'], ['S. Jadhav', 'wicketkeeper'], ['T. Gomes', 'batter'], ['V. Patil', 'bowler'], ['H. Joshi', 'bowler'], ['M. Kale', 'bowler'], ['Z. Khan', 'bowler'], ['P. More', 'bowler']],
  },
  panthers: {
    name: 'Pune Panthers', short: 'PUN', home: 'Sahyadri Stadium, Pune', captain: 'S. Gokhale', coach: 'A. Bhide',
    about: 'Young squad built around wrist spin. They defend low totals well on slow pitches.',
    squad: [['S. Gokhale', 'batter'], ['O. Kulkarni', 'batter'], ['A. Sathe', 'batter'], ['M. Inamdar', 'batter'], ['R. Bapat', 'wicketkeeper'], ['J. Dsouza', 'batter'], ['C. Limaye', 'bowler'], ['D. Wagh', 'bowler'], ['K. Ranade', 'bowler'], ['L. Phadke', 'bowler'], ['Y. Shinde', 'bowler']],
  },
  jaguars: {
    name: 'Jaipur Jaguars', short: 'JAI', home: 'Pink City Arena, Jaipur', captain: 'V. Rathore', coach: 'M. Shekhawat',
    about: 'Balanced side with two all-round options. Their death bowling is the best in the league.',
    squad: [['V. Rathore', 'batter'], ['I. Saini', 'batter'], ['G. Choudhary', 'batter'], ['A. Meena', 'batter'], ['B. Sharma', 'wicketkeeper'], ['N. Bishnoi', 'batter'], ['P. Chahar', 'bowler'], ['R. Ahmed', 'bowler'], ['S. Kumawat', 'bowler'], ['T. Garg', 'bowler'], ['U. Yadav', 'bowler']],
  },
  cyclones: {
    name: 'Chennai Cyclones', short: 'CHE', home: 'Marina Grounds, Chennai', captain: 'S. Krishnan', coach: 'R. Iyengar',
    about: 'Patient batting side that builds through the middle overs. Strong home record on turning pitches.',
    squad: [['S. Krishnan', 'batter'], ['A. Raman', 'batter'], ['K. Murali', 'batter'], ['V. Subramanian', 'batter'], ['N. Jagadeesan', 'wicketkeeper'], ['P. Arjun', 'batter'], ['M. Siddharth', 'bowler'], ['L. Balaji', 'bowler'], ['T. Natarajan', 'bowler'], ['G. Selvam', 'bowler'], ['D. Prakash', 'bowler']],
  },
};

// [id, home key, away key, team batting first, date, seed]
const FINISHED = [
  ['r1', 'mariners', 'panthers', 'mariners', '2026-12-14', 11],
  ['r2', 'jaguars', 'cyclones', 'cyclones', '2026-12-16', 23],
  ['r3', 'falcons', 'mariners', 'falcons', '2026-12-18', 37],
  ['r4', 'chargers', 'jaguars', 'jaguars', '2026-12-20', 41],
  ['r5', 'panthers', 'cyclones', 'panthers', '2026-12-22', 59],
  ['r6', 'chargers', 'falcons', 'chargers', '2026-12-24', 73],
];

// [id, home key, away key, date (IST start 19:30)]
const UPCOMING = [
  ['u1', 'mariners', 'jaguars', '2026-12-28'],
  ['u2', 'cyclones', 'falcons', '2026-12-30'],
  ['u3', 'panthers', 'chargers', '2027-01-02'],
  ['u4', 'jaguars', 'falcons', '2027-01-04'],
  ['u5', 'chargers', 'mariners', '2027-01-06'],
];

const DISMISSAL_NAMES = { caught: 'caught', bowled: 'bowled', lbw: 'lbw', runout: 'run out', stumped: 'stumped', hitwicket: 'hit wicket' };

function squadOf(key) {
  const t = TEAMS[key];
  return t.squad.map(([name, kind], i) => ({ id: `${t.short.toLowerCase()}${i + 1}`, name, kind }));
}

function inningsState(innings, batKey, bowlKey, target) {
  const bat = squadOf(batKey);
  const bowl = squadOf(bowlKey);
  return createInningsState({
    innings,
    battingTeam: TEAMS[batKey].name,
    bowlingTeam: TEAMS[bowlKey].name,
    battingOrder: bat.map((p) => p.id),
    bowlerIds: bowl.filter((p) => p.kind === 'bowler').map((p) => p.id),
    target,
  });
}

function playMatch([id, homeKey, awayKey, firstKey, date, seed]) {
  const rng = createSeededRng(seed);
  const secondKey = firstKey === homeKey ? awayKey : homeKey;
  const names = new Map([...squadOf(homeKey), ...squadOf(awayKey)].map((p) => [p.id, p.name]));
  const start = Date.parse(`${date}T14:00:00Z`);
  let seq = 0;
  const all = [];
  const folded = [];
  for (const [inn, batKey, bowlKey] of [[1, firstKey, secondKey], [2, secondKey, firstKey]]) {
    let state = inningsState(inn, batKey, bowlKey, inn === 2 ? folded[0].state.runs : null);
    const balls = [];
    while (state.status !== 'ended') {
      const r = applyBall(state, sampleOutcome(rng));
      if (!r.ok) throw new Error(`${id}: engine rejected a ball: ${r.error?.reason}`);
      state = r.state;
      seq += 1;
      const rec = toBallRecord({ matchId: id, seq, cycle: 1, ball: r.ball, names, timestamp: start + seq * 40000 });
      balls.push(rec);
      all.push(rec);
    }
    folded.push({ state, balls });
  }
  const innings = folded.map((f) => toInnings(f, names));
  const result = resultText(innings);
  return {
    id,
    status: 'finished',
    date,
    venue: TEAMS[homeKey].home,
    teamA: TEAMS[homeKey].name,
    teamB: TEAMS[awayKey].name,
    toss: `${TEAMS[firstKey].name} won the toss and chose to bat`,
    result,
    playerOfMatch: playerOfMatch(innings, result),
    highlights: highlights(innings, all),
    innings,
    // Only what the worm and Manhattan charts read.
    balls: all.map((b) => ({ seq: b.seq, cycle: 1, innings: b.innings, over: b.over, totalRuns: b.totalRuns, legal: b.legal, wicket: b.wicket })),
  };
}

const best = (list, score) => list.reduce((a, b) => (score(b) > score(a) ? b : a));

function playerOfMatch(innings, result) {
  const winner = innings.find((i) => result?.startsWith(i.battingTeam))?.battingTeam;
  const rows = [];
  for (const inn of innings) {
    for (const b of inn.batting) rows.push({ name: b.name, team: inn.battingTeam, pts: b.runs, bat: b, bowl: null });
    for (const b of inn.bowling) {
      const ex = rows.find((r) => r.name === b.name);
      const pts = b.wickets * 20 - Math.max(0, b.runs - 30) / 2;
      if (ex) { ex.pts += pts; ex.bowl = b; } else rows.push({ name: b.name, team: inn.bowlingTeam, pts, bat: null, bowl: b });
    }
  }
  const pool = winner ? rows.filter((r) => r.team === winner) : rows;
  const p = best(pool, (r) => r.pts);
  const parts = [];
  if (p.bat && p.bat.balls > 0) parts.push(`${p.bat.runs} (${p.bat.balls})`);
  if (p.bowl) parts.push(`${p.bowl.wickets}/${p.bowl.runs}`);
  return { name: p.name, team: p.team, figures: parts.join(' and ') };
}

function highlights(innings, balls) {
  const out = [];
  for (const inn of innings) {
    const top = best(inn.batting, (b) => b.runs * 1000 - b.balls);
    out.push(`${top.name} top-scored for ${inn.battingTeam} with ${top.runs} off ${top.balls} balls (${top.fours} fours, ${top.sixes} sixes).`);
  }
  const allBowling = innings.flatMap((i) => i.bowling.map((b) => ({ ...b, team: i.bowlingTeam })));
  const bb = best(allBowling, (b) => b.wickets * 1000 - b.runs);
  out.push(`Best bowling: ${bb.name} (${bb.team}) took ${bb.wickets} for ${bb.runs} in ${bb.overs} overs.`);
  const sixes = balls.filter((b) => b.runs === 6 && b.extraType == null).length;
  const fours = balls.filter((b) => b.runs === 4 && b.extraType == null).length;
  out.push(`The match produced ${fours} fours and ${sixes} sixes.`);
  const types = {};
  for (const b of balls) if (b.wicket) types[b.dismissal.type] = (types[b.dismissal.type] ?? 0) + 1;
  const common = Object.entries(types).sort((a, b) => b[1] - a[1])[0];
  if (common) out.push(`${common[1]} of the ${Object.values(types).reduce((a, b) => a + b, 0)} wickets were ${DISMISSAL_NAMES[common[0]] ?? common[0]}.`);
  return out;
}

// Form and head-to-head come from the finished matches above, so they always agree.
function formOf(key, finished) {
  const name = TEAMS[key].name;
  return finished
    .filter((m) => m.teamA === name || m.teamB === name)
    .map((m) => (m.result === 'Match tied' ? 'T' : m.result.startsWith(name) ? 'W' : 'L'));
}

function upcoming([id, homeKey, awayKey, date], finished) {
  const team = (key) => {
    const t = TEAMS[key];
    return {
      name: t.name,
      short: t.short,
      captain: t.captain,
      coach: t.coach,
      home: t.home,
      about: t.about,
      form: formOf(key, finished),
      probableXI: squadOf(key).map((p) => ({ name: p.name, role: p.kind })),
    };
  };
  const a = TEAMS[homeKey].name;
  const b = TEAMS[awayKey].name;
  const meetings = finished.filter((m) => [m.teamA, m.teamB].includes(a) && [m.teamA, m.teamB].includes(b));
  return {
    id,
    status: 'upcoming',
    date,
    startTime: '19:30 IST',
    venue: TEAMS[homeKey].home,
    teamA: a,
    teamB: b,
    headToHead: meetings.map((m) => ({ id: m.id, date: m.date, result: m.result })),
    teams: [team(homeKey), team(awayKey)],
  };
}

const finished = FINISHED.map(playMatch).sort((x, y) => y.date.localeCompare(x.date));
const data = { finished, upcoming: UPCOMING.map((u) => upcoming(u, finished)) };
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(data) + '\n');
// Small index for the match list (the landing page), so it doesn't carry the scorecards.
const card = ({ id, status, date, venue, teamA, teamB, result, startTime }) => ({ id, status, date, venue, teamA, teamB, ...(result ? { result } : { startTime }) });
writeFileSync(OUT_LIST, JSON.stringify({ finished: data.finished.map(card), upcoming: data.upcoming.map(card) }, null, 1) + '\n');
for (const m of finished) console.log(`${m.id} ${m.teamA} v ${m.teamB}: ${m.innings.map((i) => `${i.runs}/${i.wickets} (${i.overs})`).join(' | ')} -> ${m.result}`);
console.log(`wrote ${OUT}`);
