export const MAX_ASK = 300;

/** True when the question can be sent (1 to 300 chars after trimming). */
export const canAsk = (q) => {
  const t = String(q ?? '').trim();
  return t.length >= 1 && t.length <= MAX_ASK;
};

export const askCounterText = (q) => `${String(q ?? '').length} / ${MAX_ASK}`;

/** Pick exactly the evidence balls, in evidence order, from a list of balls. Missing seqs are skipped. */
export function pickEvidence(evidence, balls) {
  const bySeq = new Map();
  for (const b of balls ?? []) bySeq.set(b.seq, b);
  const out = [];
  for (const seq of Array.isArray(evidence) ? evidence : []) {
    const b = bySeq.get(seq);
    if (b) out.push(b);
  }
  return out;
}

/** Evidence seqs not present in the given balls. */
export function missingEvidence(evidence, balls) {
  const have = new Set((balls ?? []).map((b) => b.seq));
  return (Array.isArray(evidence) ? evidence : []).filter((s) => !have.has(s));
}

/** Minimum seq to request so GET balls?since=<minSeq-1> covers all evidence. */
export const sinceForEvidence = (evidence) => Math.max(0, Math.min(...evidence) - 1);

/** Summary is shown with an "AI" label only when its source is gemini. */
export const showSummaryAi = (s) => s?.source === 'gemini';

/** Normalise a WS summary message or GET /summary body into a summary object (or null). */
export function normaliseSummary(x) {
  const s = x?.summary ?? x;
  if (!s || typeof s.text !== 'string') return null;
  return {
    matchId: s.matchId,
    cycle: s.cycle,
    innings: s.innings,
    text: s.text,
    highlights: Array.isArray(s.highlights) ? s.highlights : [],
    source: s.source,
  };
}

/** Keep the newest summary (by cycle, then innings). */
export function mergeSummary(cur, next) {
  if (!next) return cur;
  if (!cur) return next;
  if ((next.cycle ?? 0) !== (cur.cycle ?? 0)) return (next.cycle ?? 0) > (cur.cycle ?? 0) ? next : cur;
  return (next.innings ?? 0) >= (cur.innings ?? 0) ? next : cur;
}

/** Add summaries (one or a list) to a list kept newest first, one per cycle and innings, at most 6. */
export function mergeSummaries(cur, incoming) {
  const all = [...(cur ?? []), ...[].concat(incoming ?? []).map(normaliseSummary).filter(Boolean)];
  const byKey = new Map();
  for (const s of all) byKey.set(`${s.cycle ?? 0}:${s.innings ?? 0}`, s); // later wins (a fresh AI version replaces a template)
  return [...byKey.values()].sort((a, b) => (b.cycle ?? 0) - (a.cycle ?? 0) || (b.innings ?? 0) - (a.innings ?? 0)).slice(0, 6);
}
