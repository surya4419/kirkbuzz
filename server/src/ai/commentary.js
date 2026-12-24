// Default commentary line selection. Pure: no network, no I/O.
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
 * The instant default line for a ball: the phrase library first, then a slot template.
 * `templates` maps player id to display name, for templateLine.
 * The optional AI detail line comes later, from ai/detailCommentary.js.
 * @returns {{ text: string, source: 'library' | 'template' }}
 */
export function selectLine({ ball, library = {}, templates, rng = Math.random }) {
  const lines = library?.[libraryKey(ball)];
  if (Array.isArray(lines) && lines.length > 0) return { text: pick(rng, lines), source: 'library' };
  return { text: templateLine(ball, templates, rng), source: 'template' };
}
