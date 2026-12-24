// Secrets scan: tracked files + bounded git history. Built-ins and git only.
// Never prints matched values; findings show location and rule name only.
// Untracked files (including .env) are never read.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isPlaceholder, scanLine } from './secret-rules.mjs';

const HISTORY_COMMITS = 2000; // bound on commits examined
const MAX_BUFFER = 512 * 1024 * 1024;
const SKIP_FILES = /(^|\/)(package-lock\.json|library\.json)$|\.(png|jpe?g|gif|webp|ico|woff2?|ttf|pdf|zip|svg)$/i;

function git(args, opts = {}) {
  return spawnSync('git', args, { encoding: 'utf8', maxBuffer: MAX_BUFFER, ...opts });
}

const findings = [];
const add = (where, line, rule) => findings.push({ where, line, rule });

const inside = git(['rev-parse', '--is-inside-work-tree']);
if (inside.status !== 0 || inside.stdout.trim() !== 'true') {
  console.error('scan-secrets: not inside a git work tree.');
  process.exit(2);
}

// 1. Tracked files in the working tree.
const tracked = git(['ls-files', '-z']).stdout.split('\0').filter(Boolean);
for (const f of tracked) {
  if (SKIP_FILES.test(f)) continue;
  let text;
  try {
    text = readFileSync(f, 'utf8');
  } catch {
    continue; // deleted or unreadable
  }
  if (text.includes('\0')) continue; // binary
  text.split(/\r?\n/).forEach((line, i) => {
    for (const rule of scanLine(line, f)) add(f, i + 1, rule);
  });
}

// 2. Environment file hygiene.
const base = (p) => p.split('/').pop();
for (const f of tracked) {
  const b = base(f);
  if ((b === '.env' || b.startsWith('.env.')) && b !== '.env.example') {
    add(f, 0, 'tracked-env-file');
  }
}
if (!tracked.includes('.env.example')) add('.env.example', 0, 'env-example-missing');
else {
  readFileSync('.env.example', 'utf8').split(/\r?\n/).forEach((line, i) => {
    const m = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) return;
    const [, key, value] = m;
    if (!/(PASSWORD|SECRET|TOKEN|API_KEY|PRIVATE_KEY|URI|URL)/.test(key)) return;
    if (value === '' || value.startsWith('redis://localhost')) return;
    if (!isPlaceholder(value)) add('.env.example', i + 1, 'env-example-non-placeholder');
  });
}
if (git(['check-ignore', '-q', '.env']).status !== 0) add('.gitignore', 0, 'env-not-ignored');

// 3. History (added lines only).
let commitsScanned = 0;
const hasCommits = git(['rev-parse', '--verify', '-q', 'HEAD']).status === 0;
if (hasCommits) {
  const log = git(['log', '-p', '--all', '--no-color', '--no-ext-diff', '-U0', `-n${HISTORY_COMMITS}`, '--format=@@COMMIT %H']);
  if (log.status !== 0) {
    console.error('scan-secrets: git log failed.');
    process.exit(2);
  }
  let commit = '';
  let file = '';
  let skip = false;
  let ln = 0;
  for (const line of log.stdout.split('\n')) {
    if (line.startsWith('@@COMMIT ')) {
      commit = line.slice(9, 19);
      commitsScanned++;
      file = '';
    } else if (line.startsWith('+++ ')) {
      file = line.startsWith('+++ b/') ? line.slice(6) : '';
      skip = !file || SKIP_FILES.test(file);
    } else if (line.startsWith('@@ ')) {
      const m = /\+(\d+)/.exec(line);
      ln = m ? Number(m[1]) : 0;
    } else if (line.startsWith('+') && !skip) {
      for (const rule of scanLine(line.slice(1), file)) add(`commit ${commit}:${file}`, ln, rule);
      ln++;
    }
  }
}

// Report. Values are never printed.
const seen = new Set();
const unique = findings.filter((f) => {
  const k = `${f.where}|${f.line}|${f.rule}`;
  return seen.has(k) ? false : (seen.add(k), true);
});
if (unique.length) {
  console.error(`scan-secrets: ${unique.length} finding(s) (values masked):`);
  for (const f of unique) {
    console.error(`  ${f.where}${f.line ? ':' + f.line : ''}  [${f.rule}]  value=****`);
  }
  process.exit(1);
}
console.log(
  `scan-secrets: OK. ${tracked.length} tracked files, ${commitsScanned} commit(s)` +
    `${hasCommits ? '' : ' (no commits yet)'} scanned; .env.example placeholders only; .env ignored.`,
);
