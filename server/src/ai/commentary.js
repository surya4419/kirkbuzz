// Commentary_Service line selection (Req 12.1, 12.2, 12.9). Pure: no network, no I/O.
import { createRequire } from 'node:module';
import { kindOf, templateLine } from './templates.js';

const pick = (rng, arr) => arr[Math.min(arr.length - 1, Math.floor(rng() * arr.length))];

/** Library key `batterId:bowlerId:outcome`; outcome is a TEMPLATE_KINDS value. */
export function libraryKey(ball) {
  return `${ball.batter}:${ball.bowler}:${kindOf(ball)}`;
}

/** Load the bundled library from disk (no database needed). */
export function loadLibrary() {
  return createRequire(import.meta.url)('./library.json');
}

/**
 * pendingLines: Map<seq, string> of already-validated Gemini lines (or a plain object).
 * templates: map of player id to display name, passed to templateLine.
 * @returns {{ text: string, source: 'gemini' | 'library' | 'template' }}
 */
export function selectLine({ ball, library = {}, pendingLines, templates, rng = Math.random }) {
  const pending = pendingLines instanceof Map ? pendingLines.get(ball.seq) : pendingLines?.[ball.seq];
  if (typeof pending === 'string' && pending.trim() !== '') return { text: pending, source: 'gemini' };

  const lines = library?.[libraryKey(ball)];
  if (Array.isArray(lines) && lines.length > 0) return { text: pick(rng, lines), source: 'library' };

  return { text: templateLine(ball, templates, rng), source: 'template' };
}
