// Documentation checks (task 25.3). Requirements 1.5, 18.7, 20.6-20.10.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { envSchema } from '../server/src/config.js';
import { scanLine, isPlaceholder } from '../scripts/secret-rules.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const README = read('README.md');
const ENV_EXAMPLE = read('.env.example');
const PKG = JSON.parse(read('package.json'));
const RENDER = read('render.yaml');

/** Text of the README section starting at a heading that matches `re`, up to the next heading of the same or higher level. */
function section(re) {
  const lines = README.split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && re.test(l));
  if (start < 0) return '';
  const level = /^(#+)/.exec(lines[start])[1].length;
  const out = [lines[start]];
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^(#+)\s/.exec(lines[i]);
    if (m && m[1].length <= level) break;
    out.push(lines[i]);
  }
  return out.join('\n');
}

describe('README documentation', () => {
  it('DOC-1: reconnect section covers subscribe, replay, skipping sent seq and gap fetch', () => {
    const s = section(/reconnecting fan/i);
    expect(s).not.toBe('');
    expect(s).toMatch(/subscribes? the socket first/i);
    expect(s).toMatch(/backlog|replay/i);
    expect(s).toMatch(/buffer/i);
    expect(s).toMatch(/skipping any `seq` at or below/i);
    expect(s).toMatch(/\/balls\?since=/);
  });

  it('DOC-2: AI-safety section covers validator, fixed templates and Intent-only Gemini output', () => {
    const s = section(/AI is prevented from inventing/i);
    expect(s).not.toBe('');
    expect(s).toMatch(/validator/i);
    expect(s).toMatch(/fixed answer templates/i);
    expect(s).toMatch(/Intent/);
    expect(s).toMatch(/closed list/i);
    expect(s).toMatch(/Gemini does not write answers/i);
  });

  it('DOC-3: 100,000-fan section names first failure, reason, symptoms and ordered mitigation incl. REDIS_URL', () => {
    const s = section(/100,000 concurrent fans/i);
    expect(s).not.toBe('');
    expect(s).toMatch(/breaks first/i);
    expect(s).toMatch(/WebSocket fan-out/i);
    expect(s).toMatch(/What you would see/i);
    expect(s).toMatch(/lag|timeout|EMFILE/i);
    const mit = s.slice(s.search(/Mitigation, in order/i));
    expect(mit).toMatch(/Mitigation, in order/i);
    const steps = mit.split(/\r?\n/).filter((l) => /^\d+\.\s/.test(l));
    expect(steps.length).toBeGreaterThanOrEqual(3);
    steps.forEach((l, i) => expect(l.startsWith(`${i + 1}. `)).toBe(true));
    expect(mit).toContain('REDIS_URL');
  });

  it('DOC-4: Gemini quota-day note contrasts midnight Pacific with AI_DAILY_CAP', () => {
    const s = section(/Provider quota/i);
    expect(s).not.toBe('');
    expect(s).toMatch(/midnight Pacific/i);
    expect(s).toContain('AI_DAILY_CAP');
    expect(s).toMatch(/UTC/);
  });

  it('DOC-5: the multi-instance section covers pub/sub, the lock, forwarding and shared limits', () => {
    const s = section(/more than one instance/i);
    expect(s).not.toBe('');
    expect(s).toMatch(/REDIS_URL/);
    expect(s).toMatch(/lock/i);
    expect(s).toMatch(/match queue/i);
    expect(s).toMatch(/forwarded/i);
    expect(s).toMatch(/prediction/i);
    expect(s).toMatch(/rate limits?/i);
  });

  it('DOC-6: README contains no secret values', () => {
    const hits = [];
    README.split(/\r?\n/).forEach((line, i) => {
      for (const rule of scanLine(line, 'README.md')) hits.push(`README.md:${i + 1} [${rule}]`);
      const m = /ADMIN_PASSWORD\s*[:=]\s*["'`]?([^\s"'`|]+)/.exec(line);
      if (m && !isPlaceholder(m[1])) hits.push(`README.md:${i + 1} [admin-password-value]`);
    });
    expect(hits).toEqual([]);
  });
});

describe('.env.example', () => {
  const entries = ENV_EXAMPLE.split(/\r?\n/)
    .map((line, i) => ({ line, i: i + 1, m: /^\s*#?\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line) }))
    .filter((e) => e.m)
    .map((e) => ({ ...e, key: e.m[1], value: e.m[2] }));

  it('DOC-7: lists every Config variable from the Zod schema', () => {
    const names = Object.keys(envSchema.shape);
    expect(names.length).toBeGreaterThan(0);
    const listed = new Set(entries.map((e) => e.key));
    expect(names.filter((n) => !listed.has(n))).toEqual([]);
  });

  it('DOC-8: uses placeholder values only', () => {
    const bad = [];
    for (const e of entries) {
      for (const rule of scanLine(e.line, '.env.example')) bad.push(`.env.example:${e.i} [${rule}]`);
      if (/(PASSWORD|SECRET|TOKEN|API_KEY|PRIVATE_KEY|URI|URL)/.test(e.key)) {
        const ok = e.value === '' || e.value.startsWith('redis://localhost') || isPlaceholder(e.value);
        if (!ok) bad.push(`.env.example:${e.i} [non-placeholder ${e.key}]`);
      }
    }
    expect(bad).toEqual([]);
  });
});

describe('Node version note', () => {
  it('DOC-9: engines.node matches the README --env-file requirement and Render still starts without it', () => {
    expect(README).toMatch(/Node\.js 20\.6 or later/);
    expect(PKG.engines.node).toBe('>=20.6');
    expect(PKG.scripts.start).not.toMatch(/--env-file/);
    expect(RENDER).toMatch(/startCommand:\s*npm start/);
    expect(RENDER).toMatch(/NODE_VERSION[\s\S]*?value:\s*"?2\d/);
  });
});
