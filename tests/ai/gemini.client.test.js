// Gemini client: failure logging and the startup notice (never the key or the prompt).
import { describe, it, expect } from 'vitest';
import { createGeminiClient } from '../../server/src/ai/geminiClient.js';

describe('Gemini client logging', () => {
  it('I6j failure log has purpose, reason and status, never the key or prompt, and is rate limited', async () => {
    const lines = [];
    let t = 0;
    const err = Object.assign(new Error('HTTP_404 SECRET-PROMPT'), { status: 404, apiStatus: 'NOT_FOUND' });
    const client = createGeminiClient({
      getConfig: () => ({ GEMINI_API_KEY: 'SECRET-KEY-123', GEMINI_MODEL: 'nope' }),
      transport: async () => {
        throw err;
      },
      log: (l) => lines.push(l),
      now: () => t,
    });
    for (let i = 0; i < 5; i++) await client.generate({ purpose: 'commentary', prompt: 'SECRET-PROMPT' });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('purpose=commentary');
    expect(lines[0]).toContain('reason=ERROR');
    expect(lines[0]).toContain('status=404');
    expect(lines[0]).toContain('NOT_FOUND');
    expect(lines[0]).toContain('check GEMINI_MODEL and GEMINI_API_KEY');
    expect(lines.join('\n')).not.toMatch(/SECRET/);

    await client.generate({ purpose: 'ask', prompt: 'p' }); // a distinct key logs at once
    expect(lines).toHaveLength(2);

    t = 61_000;
    await client.generate({ purpose: 'commentary', prompt: 'p' });
    expect(lines).toHaveLength(3);
    expect(lines[2]).toContain('+4 suppressed');
  });

  it('I6j NO_KEY logs one startup notice and nothing per call; the startup line has model and key yes/no only', async () => {
    const lines = [];
    const noKey = createGeminiClient({ getConfig: () => ({ GEMINI_MODEL: 'm-1' }), log: (l) => lines.push(l) });
    noKey.announce();
    for (let i = 0; i < 3; i++) expect(await noKey.generate({ purpose: 'commentary', prompt: 'p' })).toEqual({ ok: false, reason: 'NO_KEY' });
    expect(lines).toEqual([
      '[gemini] model=m-1 key=no',
      'Gemini disabled: GEMINI_API_KEY not set, using library/template commentary',
    ]);

    const withKey = [];
    createGeminiClient({ getConfig: () => ({ GEMINI_API_KEY: 'SECRET-KEY-123' }), log: (l) => withKey.push(l) }).announce();
    expect(withKey).toHaveLength(1);
    expect(withKey[0]).toContain('key=yes');
    expect(withKey[0]).not.toContain('SECRET');
  });
});
