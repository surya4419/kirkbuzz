// Build-time check: every library line must pass the Commentary_Validator. Exit 1 on any rejection.
import { readFileSync } from 'node:fs';
import { validateLine } from '../server/src/ai/validator.js';
import { FALCON_NAMES, CHARGER_NAMES } from '../server/src/models/seed.js';

const library = JSON.parse(readFileSync(new URL('../server/src/ai/library.json', import.meta.url), 'utf8'));
const squadNames = [...FALCON_NAMES, ...CHARGER_NAMES];

let lines = 0;
const bad = [];
for (const [key, arr] of Object.entries(library)) {
  if (!Array.isArray(arr) || arr.length === 0) bad.push(`${key}: no lines`);
  for (const line of arr ?? []) {
    lines += 1;
    const r = validateLine(line, { squadNames });
    if (!r.ok) bad.push(`${key}: ${r.reason}: ${line}`);
  }
}
if (bad.length > 0) {
  console.error(`Library check failed (${bad.length} problems):`);
  for (const b of bad.slice(0, 50)) console.error(`  ${b}`);
  process.exit(1);
}
console.log(`Library OK: ${Object.keys(library).length} keys, ${lines} lines`);
