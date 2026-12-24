/**
 * Detailed AI commentary (optional extra layer, Groq).
 *
 * Every ball already has its instant one-line commentary. This layer queues
 * balls and, every DETAIL_BATCH balls (default 20) while someone is watching,
 * asks Groq for a richer line per ball. Valid lines are stored on the ball
 * (`aiCommentary`) and pushed as { type: 'commentary', matchId, seq, text }.
 *
 * Guardrails (spec section 10a): the model sees only each ball's own facts,
 * and a line is kept only if it passes the commentary validator: no digits,
 * no number words (except "four"/"six" when that is the outcome), and no
 * names other than that ball's batter, non-striker and bowler.
 * The live feed never waits for this: the hook only queues.
 */
import { validateLine } from './validator.js';
import { dismissalType } from '../sim/record.js';

export const DEFAULT_DETAIL_BATCH = 20;
export const DETAIL_MAX_LEN = 240;

const SYSTEM =
  'You are a lively T20 cricket commentator. You write one or two vivid sentences per delivery ' +
  'that read as a continuous broadcast. You never invent facts.';

/** Plain-words outcome of a stored ball, for the prompt. */
export function outcomeText(b) {
  const w = dismissalType(b);
  if (b.wicket) return w === 'runout' ? 'wicket: run out' : `wicket: ${w ?? 'out'}`;
  if (b.extraType === 'wide') return b.extras > 1 ? 'wide, and they ran as well' : 'wide';
  if (b.extraType === 'noball') return b.runs ? `no ball, hit for ${b.runs === 4 ? 'four' : b.runs === 6 ? 'six' : 'runs'}` : 'no ball';
  if (b.extraType === 'bye') return 'byes';
  if (b.extraType === 'legbye') return 'leg byes';
  return { 0: 'dot ball', 1: 'single', 2: 'two runs', 3: 'three runs', 4: 'four', 6: 'six' }[b.runs] ?? 'runs';
}

export function buildDetailPrompt(balls) {
  const items = balls.map((b) => ({
    seq: b.seq,
    batter: b.batter,
    nonStriker: b.nonStriker,
    bowler: b.bowler,
    outcome: outcomeText(b),
  }));
  return (
    'Write commentary for each delivery below, in order, so it flows like a live broadcast.\n' +
    'Rules for every line: one or two sentences, at most thirty-five words; use only the names given for that delivery; ' +
    'describe only that delivery\'s outcome; no scores, totals, records, statistics, crowd, weather or history; ' +
    'write no digits and no number words, except the word "four" or "six" when that is the outcome.\n' +
    'Return JSON: {"lines": [{"seq": <seq>, "line": "<text>"}]} with one entry per delivery.\n' +
    `Deliveries: ${JSON.stringify(items)}`
  );
}

/** True when `line` is safe for ball `b`. */
export function validDetail(line, b) {
  if (typeof line !== 'string') return false;
  const text = line.trim();
  // "four" / "six" are allowed only when they name this ball's boundary.
  const boundary = b.runs === 4 ? /\bfours?\b/gi : b.runs === 6 ? /\bsix(es)?\b/gi : null;
  const checked = boundary ? text.replace(boundary, 'boundary') : text;
  const names = [b.batter, b.nonStriker, b.bowler].filter(Boolean);
  return validateLine(checked, { squadNames: names, maxLen: DETAIL_MAX_LEN }).ok;
}

/** Parse { lines: [{ seq, line }] } (or a bare array) into Map<seq, line>. */
export function parseDetailReply(text) {
  let raw;
  try {
    const s = String(text ?? '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
    raw = JSON.parse(s);
  } catch {
    return new Map();
  }
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.lines) ? raw.lines : [];
  const out = new Map();
  for (const item of list) {
    const seq = Number(item?.seq);
    if (Number.isSafeInteger(seq) && typeof item?.line === 'string' && !out.has(seq)) out.set(seq, item.line.trim());
  }
  return out;
}

/**
 * @param {object} deps
 * @param {{ enabled(): boolean, generate({ system, prompt }) }} deps.groq
 * @param {{ someoneWatching(): boolean }} deps.presence
 * @param {(matchId, seq, text) => Promise<void>} deps.saveDetail
 * @param {(matchId, message) => void} deps.broadcastMessage
 */
export function createDetailCommentary({
  groq,
  presence,
  saveDetail = async () => {},
  broadcastMessage = () => {},
  batchSize = DEFAULT_DETAIL_BATCH,
  onError = () => {},
}) {
  const queues = new Map(); // matchId -> records
  const inFlight = new Set();

  async function flush(matchId) {
    const queue = queues.get(matchId) ?? [];
    if (queue.length < batchSize || inFlight.has(matchId)) return;
    const batch = queue.splice(0, queue.length);
    // Spend quota only while someone is watching; the queue is cleared either way.
    if (!groq?.enabled?.() || presence?.someoneWatching?.() !== true) return;
    inFlight.add(matchId);
    try {
      const res = await groq.generate({ system: SYSTEM, prompt: buildDetailPrompt(batch) });
      if (!res?.ok) return;
      const lines = parseDetailReply(res.text);
      for (const b of batch) {
        const line = lines.get(b.seq);
        if (!validDetail(line, b)) continue;
        b.aiCommentary = line; // the ring buffer holds this record, so replays include it
        try {
          broadcastMessage(matchId, { type: 'commentary', matchId, seq: b.seq, text: line });
        } catch (err) {
          onError(err);
        }
        Promise.resolve(saveDetail(matchId, b.seq, line)).catch(onError);
      }
    } catch (err) {
      onError(err);
    } finally {
      inFlight.delete(matchId);
    }
  }

  return {
    /** Simulator hook: queue only, never awaited work on the delivery path. */
    hooks: {
      afterBall({ matchId, record }) {
        const q = queues.get(matchId) ?? [];
        q.push(record);
        // While a request is out, keep only the newest batch so a slow provider cannot build a backlog.
        if (q.length > batchSize) q.splice(0, q.length - batchSize);
        queues.set(matchId, q);
        if (q.length >= batchSize) flush(matchId).catch(onError);
      },
    },
    flush,
    pending: (matchId) => queues.get(matchId)?.length ?? 0,
  };
}
