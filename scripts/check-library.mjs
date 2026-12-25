// Build-time check: every library line must pass validLibraryLine for its own key
// (only that key's batter and bowler, no digits, no number words except the outcome's own).
// Exit 1 on any rejection.
import { readFileSync } from 'node:fs';
import { validLibraryLine } from '../server/src/ai/validator.js';
import { TEMPLATE_KINDS } from '../server/src/ai/templates.js';
import { playerNameMap } from '../server/src/sim/roster.js';

const library = JSON.parse(readFileSync(new URL('../server/src/ai/library.json', import.meta.url), 'utf8'));
let meta = {};
try {
  meta = JSON.parse(readFileSync(new URL('../server/src/ai/library.meta.json', import.meta.url), 'utf8'));
} catch {
  /* no metadata */
}
const names = playerNameMap();
let lines = 0;
const bad = [];
for (const [key, arr] of Object.entries(library)) {
  const [b, w, kind] = key.split(':');
  if (!names.has(b) || !names.has(w) || !TEMPLATE_KINDS.includes(kind)) bad.push(`${key}: unknown key`);
  if (!Array.isArray(arr) || arr.length === 0) bad.push(`${key}: no lines`);
  for (const line of arr ?? []) {
    lines += 1;
    if (!validLibraryLine(line, { kind, batter: names.get(b), bowler: names.get(w) })) bad.push(`${key}: ${line}`);
  }
}
if (bad.length > 0) {
  console.error(`Library check failed (${bad.length} problems):`);
  for (const x of bad.slice(0, 50)) console.error(`  ${x}`);
  process.exit(1);
}
console.log(`Library OK: ${Object.keys(library).length} keys, ${lines} lines, origin ${meta.origin ?? 'unknown'}${meta.model ? ` (${meta.model})` : ''}`);
