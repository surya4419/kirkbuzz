// Playwright tests PWA-1..PWA-8 (task 23.12), run against the production build served by the real server.
//   PWA-1 manifest linked and valid, icons fetch as images        (Req 17.1)
//   PWA-2 Service_Worker registers and becomes active              (Req 17.3)
//   PWA-3 offline + cached scorecard shows "Offline, last updated HH:MM" (Req 17.4)
//   PWA-4 offline + never visited shows "No offline scorecard available"  (Req 17.4)
//   PWA-5 /status shows connected, then reconnecting/disconnected on WS drop (Req 17.12)
//   PWA-6 /status lastSeq updates within 1 s of a new ball          (Req 17.12)
//   PWA-7 voice button hidden without SpeechRecognition             (Req 17.10, 19.4)
//   PWA-8 voice transcript fills input without submitting; 'not-allowed' shows a readable message (Req 17.10, 19.4)
import { test, expect } from '@playwright/test';

const T = 15_000;

async function firstMatchId(request) {
  const res = await request.get('/api/matches');
  expect(res.ok()).toBe(true);
  const { matches } = await res.json();
  expect(matches.length).toBeGreaterThan(0);
  return String(matches[0].id ?? matches[0]._id);
}

/** Resolves once the page is controlled by an active Service_Worker. */
async function waitControlled(page) {
  await page.waitForFunction(() => 'serviceWorker' in navigator && navigator.serviceWorker.controller !== null, null, { timeout: 20_000 });
}

/** Visit online until the SW controls the page, the app shell is cached and the scorecard of `id` is cached. */
async function warmCaches(page, id) {
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await waitControlled(page);
  await page.reload(); // controlled load, so /assets/* are cached at runtime
  await expect(page.getByRole('heading', { name: 'Matches' })).toBeVisible({ timeout: T });
  await page.goto(`/matches/${encodeURIComponent(id)}`);
  await expect(page.getByTestId('score-block')).toBeVisible({ timeout: T });
  await expect
    .poll(
      () =>
        page.evaluate(async (mid) => {
          const hit = await caches.match(new Request(`/api/matches/${encodeURIComponent(mid)}`));
          return Boolean(hit);
        }, id),
      { timeout: T },
    )
    .toBe(true);
}

test.describe('PWA', () => {
  test('PWA-1 manifest is linked and valid, and its icons fetch as images', async ({ page, request }) => {
    await page.goto('/');
    const href = await page.locator('link[rel="manifest"]').getAttribute('href', { timeout: T });
    expect(href).toBeTruthy();
    const res = await request.get(href);
    expect(res.status()).toBe(200);
    const m = await res.json();
    expect(typeof m.name).toBe('string');
    expect(m.name.length).toBeGreaterThan(0);
    expect(m.start_url).toBeTruthy();
    expect(['standalone', 'fullscreen', 'minimal-ui']).toContain(m.display);
    expect(Array.isArray(m.icons)).toBe(true);
    expect(m.icons.length).toBeGreaterThan(0);
    for (const icon of m.icons) {
      const r = await request.get(icon.src);
      expect(r.status(), icon.src).toBe(200);
      expect(r.headers()['content-type'], icon.src).toMatch(/^image\//);
    }
  });

  test('PWA-2 Service_Worker registers and becomes active', async ({ page }) => {
    await page.goto('/');
    const script = await page.evaluate(async () => (await navigator.serviceWorker.ready).active?.scriptURL);
    expect(script).toMatch(/\/sw\.js$/);
    await expect
      .poll(() => page.evaluate(async () => (await navigator.serviceWorker.ready).active?.state), { timeout: T })
      .toBe('activated');
  });

  test('PWA-3 offline with a cached scorecard shows "Offline, last updated HH:MM"', async ({ page, request, context }) => {
    const id = await firstMatchId(request);
    await warmCaches(page, id);
    await context.setOffline(true);
    try {
      await page.reload();
      await expect(page.getByTestId('offline-indicator')).toContainText(/Offline, last updated \d{2}:\d{2}/, { timeout: T });
    } finally {
      await context.setOffline(false);
    }
  });

  test('PWA-4 offline for a match never visited shows "No offline scorecard available"', async ({ page, request, context }) => {
    const id = await firstMatchId(request);
    await warmCaches(page, id);
    await context.setOffline(true);
    try {
      await page.goto('/matches/never-visited-match');
      await expect(page.getByText('No offline scorecard available')).toBeVisible({ timeout: T });
    } finally {
      await context.setOffline(false);
    }
  });

  /** Proxy the page's WebSockets to the real server so tests can observe messages and drop the link. */
  async function proxyWs(page) {
    const ctl = { routes: [], balls: [], refuse: false };
    await page.routeWebSocket(/\/ws\?/, (ws) => {
      if (ctl.refuse) {
        ws.close();
        return;
      }
      const server = ws.connectToServer();
      ctl.routes.push(ws);
      ws.onMessage((m) => server.send(m));
      server.onMessage((m) => {
        try {
          const j = JSON.parse(String(m));
          if (j.type === 'ball') ctl.balls.push({ seq: j.seq, at: Date.now() });
        } catch {
          /* non-JSON frame */
        }
        ws.send(m);
      });
    });
    return ctl;
  }

  test('PWA-5 status page shows connected, then reconnecting or disconnected when the WebSocket drops', async ({ page }) => {
    const ctl = await proxyWs(page);
    await page.goto('/status');
    await expect(page.getByTestId('status-state')).toHaveText('connected', { timeout: T });
    ctl.refuse = true;
    for (const r of ctl.routes) r.close();
    await expect(page.getByTestId('status-state')).toHaveText(/^(reconnecting|disconnected)$/, { timeout: 5_000 });
  });

  test('PWA-6 status page lastSeq updates within 1 second of a new ball', async ({ page }) => {
    // The backlog replay below is relayed message by message through the test proxy, which takes
    // ~13 s for ~3,700 balls on an idle machine and much longer with parallel workers. Only this
    // sync precondition gets the longer budget; the 1 s assertion at the end is unchanged.
    test.setTimeout(180_000);
    const ctl = await proxyWs(page);
    await page.goto('/status');
    await expect(page.getByTestId('status-state')).toHaveText('connected', { timeout: T });
    const lastSeqEl = page.getByTestId('status-lastseq');
    // The page connects from the match's current lastSeq, so only new balls (and any brief backlog) arrive.
    // Wait until the page shows the newest relayed Seq and the stream has gone quiet (live cadence).
    await expect
      .poll(
        async () => {
          const last = ctl.balls[ctl.balls.length - 1];
          if (!last) return false;
          const newest = ctl.balls.reduce((m, b) => Math.max(m, b.seq), 0);
          return Number(await lastSeqEl.textContent()) >= newest && Date.now() - last.at > 300;
        },
        { timeout: 120_000 },
      )
      .toBe(true);
    // Wait for the next ball, then measure the UI delay.
    const before = ctl.balls.length;
    await expect.poll(() => ctl.balls.length, { timeout: 30_000 }).toBeGreaterThan(before);
    const { seq, at } = ctl.balls[before]; // the first ball after the sync
    // Req 17.12: lastSeq reflects the ball within 1 second of its arrival.
    await expect
      .poll(async () => Number(await lastSeqEl.textContent()), { timeout: Math.max(200, 1_000 - (Date.now() - at)) })
      .toBeGreaterThanOrEqual(seq);
  });

  async function signUpAndOpenAsk(page, request) {
    const id = await firstMatchId(request);
    const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    await page.goto('/signup');
    await page.getByLabel('Email').fill(`pwa-${stamp}@example.test`);
    await page.getByLabel(/^Password/).fill('Pwa-voice-pass-123');
    await page.getByLabel(/^Name/).fill(`pwa${stamp}`.slice(0, 20));
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page).toHaveURL(/\/$/, { timeout: T });
    await page.goto(`/matches/${encodeURIComponent(id)}`);
    await page.getByRole('button', { name: 'Ask the match' }).click();
    await expect(page.getByLabel('Question')).toBeVisible({ timeout: T });
  }

  test('PWA-7 voice button is hidden when SpeechRecognition is absent', async ({ page, request }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'SpeechRecognition', { value: undefined, configurable: true });
      Object.defineProperty(window, 'webkitSpeechRecognition', { value: undefined, configurable: true });
    });
    await signUpAndOpenAsk(page, request);
    await expect(page.getByTestId('voice-button')).toHaveCount(0);
  });

  test('PWA-8 voice transcript fills the input without submitting; not-allowed shows a readable message', async ({ page, request }) => {
    await page.addInitScript(() => {
      class FakeRecognition {
        start() {
          setTimeout(() => {
            if (window.__voiceMode === 'error') {
              this.onerror?.({ error: 'not-allowed' });
            } else {
              this.onresult?.({ results: [[{ transcript: 'who is the top scorer' }]] });
            }
            this.onend?.();
          }, 50);
        }
        stop() {}
      }
      window.SpeechRecognition = FakeRecognition;
      window.webkitSpeechRecognition = FakeRecognition;
    });
    let asked = 0;
    await page.route('**/api/matches/*/ask', (route) => {
      asked += 1;
      return route.abort();
    });
    await signUpAndOpenAsk(page, request);
    const input = page.getByLabel('Question');
    const button = page.getByTestId('voice-button');
    await expect(button).toBeVisible({ timeout: T });

    await page.evaluate(() => { window.__voiceMode = 'ok'; });
    await button.click();
    await expect(input).toHaveValue('who is the top scorer', { timeout: 5_000 });
    await page.waitForTimeout(500); // a wrongful auto-submit would have fired by now
    expect(asked).toBe(0);
    await expect(page.getByTestId('answer-card')).toHaveCount(0);

    await input.fill('typed question');
    await page.evaluate(() => { window.__voiceMode = 'error'; });
    await button.click();
    await expect(page.getByTestId('voice-error')).toContainText('Microphone access was denied', { timeout: 5_000 });
    await expect(input).toHaveValue('typed question');
    expect(asked).toBe(0);
  });
});
