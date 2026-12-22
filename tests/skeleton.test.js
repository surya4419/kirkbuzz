import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { z } from 'zod';
import { createApp } from '../server/src/app.js';
import { AppError } from '../server/src/lib/errors.js';
import { errorHandler } from '../server/src/middleware/errorHandler.js';
import { main } from '../server/src/index.js';
import { parseBallInterval, validateConfig } from '../server/src/config.js';

const INDEX_HTML = '<!doctype html><html><body><div id="root">KRIKBUZZ_INDEX</div></body></html>';
let webDist;

beforeAll(() => {
  webDist = fs.mkdtempSync(path.join(os.tmpdir(), 'krikbuzz-dist-'));
  fs.writeFileSync(path.join(webDist, 'index.html'), INDEX_HTML);
});
afterAll(() => {
  fs.rmSync(webDist, { recursive: true, force: true });
});

/** Tiny app that throws the given error, wired to the real errorHandler. */
function appThrowing(err) {
  const app = express();
  app.get('/boom', () => {
    throw err;
  });
  app.use(errorHandler);
  return app;
}

describe('F1: health endpoint', () => {
  it('F1: GET /api/health returns 200 { status: "ok" } with no AI provider call', async () => {
    const aiProvider = { generate: vi.fn(), call: vi.fn() };
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      const app = createApp({ webDist, aiProvider });
      const res = await request(app).get('/api/health');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'ok' });
      expect(aiProvider.generate).not.toHaveBeenCalled();
      expect(aiProvider.call).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe('F2: SPA fallback and unknown API paths', () => {
  it('F2: non-/api GET returns index.html', async () => {
    const app = createApp({ webDist });
    for (const p of ['/', '/match/abc', '/some/deep/route']) {
      const res = await request(app).get(p);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/html/);
      expect(res.text).toContain('KRIKBUZZ_INDEX');
    }
  });

  it('F2: unknown /api path returns 404 JSON and never index.html', async () => {
    const app = createApp({ webDist });
    for (const p of ['/api/nope', '/api/matches/zzz/unknown']) {
      const res = await request(app).get(p);
      expect(res.status).toBe(404);
      expect(res.headers['content-type']).toMatch(/json/);
      expect(res.body).toEqual({ error: { code: 'NOT_FOUND', message: expect.any(String) } });
      expect(res.text).not.toContain('KRIKBUZZ_INDEX');
    }
  });
});

describe('Error_Envelope shapes', () => {
  it('U-ENV-1: AppError maps to { error: { code, message } } with its status', async () => {
    const res = await request(appThrowing(new AppError('FORBIDDEN', 403, 'Nope'))).get('/boom');
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: { code: 'FORBIDDEN', message: 'Nope' } });
  });

  it('U-ENV-2: AppError with fields includes them in the envelope', async () => {
    const fields = [{ path: 'email', message: 'bad' }];
    const res = await request(appThrowing(new AppError('VALIDATION', 400, 'Invalid', fields))).get('/boom');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: { code: 'VALIDATION', message: 'Invalid', fields } });
  });

  it('U-ENV-3: ZodError maps to 400 VALIDATION with field paths', async () => {
    const parsed = z.object({ name: z.string() }).safeParse({ name: 1 });
    const res = await request(appThrowing(parsed.error)).get('/boom');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(res.body.error.fields[0].path).toBe('name');
  });

  it('U-ENV-4: Mongo E11000 maps to 409 DUPLICATE', async () => {
    const err = Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    const res = await request(appThrowing(err)).get('/boom');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DUPLICATE');
  });
});

describe('Unexpected errors', () => {
  it('U-500-1: unexpected error returns INTERNAL 500 with no stack trace', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const err = new Error('secret db password leaked');
      const res = await request(appThrowing(err)).get('/boom');
      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: { code: 'INTERNAL', message: 'Internal server error' } });
      expect(res.text).not.toMatch(/stack|at .*\(|\.js:\d+/i);
      expect(res.text).not.toContain('secret db password');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('Missing-config exit path', () => {
  it('U-CFG-1: missing config logs every missing name, does not listen, exits 1', () => {
    const log = { error: vi.fn(), warn: vi.fn(), log: vi.fn() };
    const exit = vi.fn();
    const createServer = vi.fn();
    const result = main({ env: {}, log, exit, createServer });
    expect(result).toBeNull();
    expect(exit).toHaveBeenCalledWith(1);
    expect(createServer).not.toHaveBeenCalled();
    const logged = log.error.mock.calls.map((c) => c[0]).join('\n');
    for (const name of ['MONGODB_URI', 'JWT_SECRET', 'ADMIN_EMAIL', 'ADMIN_PASSWORD']) {
      expect(logged).toContain(name);
    }
  });

  it('U-CFG-2: valid config listens on the configured PORT and does not exit', () => {
    const log = { error: vi.fn(), warn: vi.fn(), log: vi.fn() };
    const exit = vi.fn();
    const listen = vi.fn();
    const createServer = vi.fn(() => ({ listen }));
    const env = {
      MONGODB_URI: 'mongodb://x',
      JWT_SECRET: 's',
      ADMIN_EMAIL: 'a@b.c',
      ADMIN_PASSWORD: 'p',
      PORT: '4567',
    };
    main({ env, log, exit, createServer });
    expect(exit).not.toHaveBeenCalled();
    expect(listen).toHaveBeenCalledWith(4567, expect.any(Function));
  });
});

describe('BALL_INTERVAL_MS warning', () => {
  it('U-BALL-1: out-of-range or non-integer values fall back to 2500 with a warning', () => {
    for (const raw of ['499', '3001', 'abc', '1.5', '-100']) {
      const r = parseBallInterval(raw);
      expect(r.value).toBe(2500);
      expect(r.warning).toEqual(expect.any(String));
    }
  });

  it('U-BALL-2: valid values are kept without a warning; unset gives 2500 without a warning', () => {
    expect(parseBallInterval('500')).toEqual({ value: 500 });
    expect(parseBallInterval('3000')).toEqual({ value: 3000 });
    expect(parseBallInterval(undefined)).toEqual({ value: 2500 });
  });

  it('U-BALL-3: bootstrap logs the BALL_INTERVAL_MS warning and still starts', () => {
    const log = { error: vi.fn(), warn: vi.fn(), log: vi.fn() };
    const exit = vi.fn();
    const createServer = vi.fn(() => ({ listen: vi.fn() }));
    const env = {
      MONGODB_URI: 'mongodb://x',
      JWT_SECRET: 's',
      ADMIN_EMAIL: 'a@b.c',
      ADMIN_PASSWORD: 'p',
      BALL_INTERVAL_MS: '99999',
    };
    expect(validateConfig(env).config.BALL_INTERVAL_MS).toBe(2500);
    main({ env, log, exit, createServer });
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('BALL_INTERVAL_MS'));
    expect(exit).not.toHaveBeenCalled();
    expect(createServer).toHaveBeenCalled();
  });
});
