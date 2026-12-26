// Playwright tests U1-U5, full set (Phase 4, task 21.5 part 1). Mapping is unchanged from match-screen.spec.js:
//   U1 score block / Over_Tape   U2 tabs, keyboard, skip link   U3 new balls / catch me up
//   U4 guest viewing             U5 404 / blocked
// This file adds the eight StateView states (stubbed with page.route / page.routeWebSocket),
// the theme switch and reduced motion. Every wait has an explicit timeout.
import { test, expect } from '@playwright/test';

const PHONE = { width: 375, height: 667 };
const T = 10_000;

async function firstMatchId(request) {
  const res = await request.get('/api/matches');
  expect(res.ok()).toBe(true);
  const { matches } = await res.json();
  expect(matches.length).toBeGreaterThan(0);
  return String(matches[0].id ?? matches[0]._id);
}

async function signUp(page, tag) {
  const email = `${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
  await page.goto('/signup');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel(/^Password/).fill('correct-horse-9');
  await page.getByLabel(/^Name/).fill('E2E Fan');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('link', { name: 'Profile' })).toBeVisible({ timeout: T });
}

const state = (page, kind) => page.locator(`[data-state="${kind}"]`);

test.describe('StateView states', () => {
  test.use({ viewport: PHONE });

  test('U5a loading: the match list shows the loading state while the fetch is delayed', async ({ page }) => {
    await page.route('**/api/matches', async (route) => {
      await new Promise((r) => setTimeout(r, 2000));
      await route.continue();
    });
    await page.goto('/');
    await expect(state(page, 'loading')).toBeVisible({ timeout: T });
    await expect(state(page, 'loading')).toHaveAttribute('aria-busy', 'true');
    await expect(state(page, 'loading')).toHaveCount(0, { timeout: T });
  });

  test('U5a empty: an empty match list shows the empty state', async ({ page }) => {
    await page.route('**/api/matches', (route) => route.fulfill({ status: 200, json: { matches: [] } }));
    await page.goto('/');
    await expect(state(page, 'empty')).toContainText('No matches yet', { timeout: T });
  });

  test('U5a error: a 500 shows the error state and Retry recovers', async ({ page, request }) => {
    const id = await firstMatchId(request);
    let calls = 0;
    await page.route('**/api/matches', (route) => {
      calls += 1;
      if (calls === 1) {
        return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL', message: 'Boom' } } });
      }
      return route.continue();
    });
    await page.goto('/');
    await expect(state(page, 'error')).toContainText('Could not load matches', { timeout: T });
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(state(page, 'error')).toHaveCount(0, { timeout: T });
    await expect(page.locator(`main a[href="/matches/${encodeURIComponent(id)}"]`)).toBeVisible({ timeout: T });
  });

  test('U5a rate-limited: a 429 with Retry-After on chat shows the seconds', async ({ page, request }) => {
    const id = await firstMatchId(request);
    await page.route(`**/api/matches/${id}/chat`, (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      return route.fulfill({
        status: 429,
        headers: { 'Retry-After': '7' },
        json: { error: { code: 'RATE_LIMITED', message: 'Too many messages' } },
      });
    });
    await signUp(page, 'rl');
    await page.goto(`/matches/${encodeURIComponent(id)}`);
    await page.getByRole('tab', { name: 'Chat' }).click();
    await page.getByLabel('Message').fill('hello there');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(state(page, 'rate-limited')).toContainText('Try again in 7 s', { timeout: T });
  });

  test('U5a locked: the Predict tab shows the locked state when no window is open', async ({ page, request }) => {
    const id = await firstMatchId(request);
    await page.route(`**/api/matches/${id}/predictions/me`, (route) =>
      route.fulfill({ status: 200, json: { window: null, prediction: null } }),
    );
    await signUp(page, 'lk');
    await page.goto(`/matches/${encodeURIComponent(id)}`);
    await page.getByRole('tab', { name: 'Predict' }).click();
    await expect(state(page, 'locked')).toBeVisible({ timeout: T });
    await expect(page.getByTestId('predict-status')).toHaveText('Locked');
    await expect(page.getByRole('group', { name: 'Runs in the over' }).getByRole('button').first()).toBeDisabled();
  });

  test('U5b blocked: a guest sees the blocked state at /admin', async ({ page }) => {
    await page.goto('/admin');
    await expect(state(page, 'blocked')).toContainText('You need an admin account to view this', { timeout: T });
  });

  test('U5c reconnecting then caught-up when the WebSocket drops', async ({ page, request }) => {
    const id = await firstMatchId(request);
    let allow = true;
    let current = null;
    await page.routeWebSocket(/\/ws\?/, (ws) => {
      if (!allow) {
        ws.close();
        return;
      }
      ws.connectToServer();
      current = ws;
    });
    await page.goto(`/matches/${encodeURIComponent(id)}`);
    await expect(state(page, 'caught-up')).toBeVisible({ timeout: 15_000 });

    allow = false;
    current.close();
    await expect(state(page, 'reconnecting')).toBeVisible({ timeout: T });
    await expect(state(page, 'caught-up')).toHaveCount(0);

    allow = true;
    await expect(state(page, 'caught-up')).toBeVisible({ timeout: 20_000 });
    await expect(state(page, 'reconnecting')).toHaveCount(0);
  });
});

test.describe('theme and motion', () => {
  test.use({ viewport: PHONE });

  test('U5d theme toggle changes data-theme and the choice persists after reload', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/');
    const html = page.locator('html');
    await expect(html).not.toHaveAttribute('data-theme', /.+/);

    await page.getByLabel('Dark').check({ timeout: T });
    await expect(html).toHaveAttribute('data-theme', 'dark', { timeout: T });
    const bgDark = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);

    await page.reload();
    await expect(html).toHaveAttribute('data-theme', 'dark', { timeout: T });
    await expect(page.getByLabel('Dark')).toBeChecked({ timeout: T });

    await page.getByLabel('Light').check({ timeout: T });
    await expect(html).toHaveAttribute('data-theme', 'light', { timeout: T });
    const bgLight = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(bgLight).not.toBe(bgDark);
    await page.reload();
    await expect(html).toHaveAttribute('data-theme', 'light', { timeout: T });
  });

  test('U5e reduced motion removes transitions and animations', async ({ page, request }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const id = await firstMatchId(request);
    // Loading skeleton uses animate-pulse; check it while the fetch is held, then a chip/button after load.
    await page.route('**/api/matches', async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      // The test may navigate on before the held request resumes; that is fine.
      await route.continue().catch(() => {});
    });
    await page.goto('/');
    const loading = state(page, 'loading');
    await expect(loading).toBeVisible({ timeout: T });
    const anim = await loading.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { name: cs.animationName, dur: cs.animationDuration };
    });
    expect(anim.name).toBe('none');
    expect(parseFloat(anim.dur)).toBe(0);

    await page.unroute('**/api/matches');
    await page.goto(`/matches/${encodeURIComponent(id)}`);
    const tab = page.getByRole('tab', { name: 'Live' });
    await expect(tab).toBeVisible({ timeout: T });
    const motion = await tab.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { td: cs.transitionDuration, an: cs.animationName, ad: cs.animationDuration };
    });
    for (const d of motion.td.split(',')) expect(parseFloat(d)).toBe(0);
    expect(motion.an).toBe('none');
    expect(parseFloat(motion.ad)).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// Part 2: U2c keyboard-only flow, U3c announcer, U4b full flow at 375x700.
// ---------------------------------------------------------------------------------------------

const ballItems = (page) => page.locator('[data-testid="ball-list"] > li');

const focusedOutlineWidth = (page) =>
  page.evaluate(() => {
    const cs = getComputedStyle(document.activeElement);
    return cs.outlineStyle === 'none' ? 0 : parseFloat(cs.outlineWidth);
  });

const TABBABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex="0"]';

test.describe('keyboard-only flow', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('U2c keyboard only: match list, into a match, all five tabs and each panel with a visible focus ring', async ({ page, request }) => {
    test.setTimeout(30_000);
    await firstMatchId(request);
    await page.goto('/');
    const link = 'main a[href^="/matches/"]';
    await expect(page.locator(link).first()).toBeVisible({ timeout: T });

    // Tab to the first match link, then Enter.
    let reached = false;
    for (let i = 0; i < 40 && !reached; i++) {
      await page.keyboard.press('Tab');
      reached = await page.evaluate((sel) => document.activeElement?.matches(sel) ?? false, link);
    }
    expect(reached).toBe(true);
    expect(await focusedOutlineWidth(page)).toBeGreaterThanOrEqual(3);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/matches\/[^/]+$/, { timeout: T });
    await expect(page.getByRole('tab', { name: 'Live' })).toBeVisible({ timeout: T });

    // Tab to the selected tab.
    let onTab = false;
    for (let i = 0; i < 40 && !onTab; i++) {
      await page.keyboard.press('Tab');
      onTab = await page.evaluate(() => document.activeElement?.getAttribute('role') === 'tab');
    }
    expect(onTab).toBe(true);

    const names = ['Live', 'Scorecard', 'Predict', 'Chat', 'Summary'];
    for (let i = 0; i < names.length; i++) {
      if (i > 0) await page.keyboard.press('ArrowRight');
      const tab = page.getByRole('tab', { name: names[i], selected: true });
      await expect(tab).toBeFocused({ timeout: T });
      expect(await focusedOutlineWidth(page)).toBeGreaterThanOrEqual(3);

      // Tab leaves the tab list for the panel (tabindex 0), then into its first control if it has one.
      const panel = page.getByRole('tabpanel');
      await expect(panel).toHaveCount(1, { timeout: T });
      await expect(panel.locator('[data-state="loading"]')).toHaveCount(0, { timeout: T });
      const firstControl = await panel.evaluate((el, sel) => {
        const c = [...el.querySelectorAll(sel)].find((n) => n.getClientRects().length > 0);
        if (!c) return null;
        c.setAttribute('data-e2e-first', '1');
        return true;
      }, TABBABLE);

      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.getAttribute('role'))).toBe('tabpanel');
      expect(await focusedOutlineWidth(page)).toBeGreaterThanOrEqual(3);
      let presses = 1;
      if (firstControl) {
        await page.keyboard.press('Tab');
        presses += 1;
        await expect(panel.locator('[data-e2e-first]')).toBeFocused({ timeout: T });
        expect(await focusedOutlineWidth(page)).toBeGreaterThanOrEqual(3);
        await panel.locator('[data-e2e-first]').evaluate((n) => n.removeAttribute('data-e2e-first'));
      }
      for (let k = 0; k < presses; k++) await page.keyboard.press('Shift+Tab');
      await expect(tab).toBeFocused({ timeout: T });
    }
  });
});

test.describe('announcer', () => {
  test.use({ viewport: PHONE });

  test('U3c the polite live region announces wicket, four, six and over end one per second, in order', async ({ page, request }) => {
    test.setTimeout(30_000);
    const id = await firstMatchId(request);
    let sock = null;
    await page.routeWebSocket(/\/ws\?/, (ws) => {
      sock = ws; // no server connection: the test is the only source of balls
    });
    await page.goto(`/matches/${encodeURIComponent(id)}`);
    await expect(state(page, 'caught-up')).toBeVisible({ timeout: 15_000 });
    expect(sock).not.toBeNull();

    const region = page.locator('[aria-live="polite"][role="status"]');
    await expect(region).toHaveAttribute('aria-live', 'polite');
    await expect(region).toHaveText('');
    await page.evaluate(() => {
      const el = document.querySelector('[aria-live="polite"][role="status"]');
      window.__ann = [];
      new MutationObserver(() => {
        const text = el.textContent;
        if (text && window.__ann[window.__ann.length - 1]?.text !== text) window.__ann.push({ text, t: performance.now() });
      }).observe(el, { childList: true, characterData: true, subtree: true });
    });

    // The client starts at the newest preloaded ball, so the stub continues from there.
    const rows = page.locator('[data-testid="ball-list"] > li[data-seq]');
    const last = (await rows.count()) ? Number(await rows.first().getAttribute('data-seq')) : 0; // newest first
    const now = new Date().toISOString();
    const base = {
      type: 'ball', matchId: id, cycle: 0, innings: 1, over: 4, delivery: 1, legal: true, // over 4 (1-based) reads 3.x
      batter: 'a', nonStriker: 'b', bowler: 'c', extras: 0, extraType: null, totalRuns: 0,
      dismissal: null, commentary: 'stub', commentarySource: 'template', timestamp: now,
    };
    const score = (runs, wickets) => ({ runs, wickets, overs: '3.6', runRate: 1, target: null });
    const burst = [
      { ...base, seq: last + 1, ball: 3, runs: 0, wicket: true, dismissal: { type: 'bowled', player: 'a' }, score: score(20, 1) },
      { ...base, seq: last + 2, ball: 4, runs: 4, wicket: false, score: score(24, 1) },
      { ...base, seq: last + 3, ball: 5, runs: 6, wicket: false, score: score(30, 1) },
      { ...base, seq: last + 4, ball: 6, runs: 0, wicket: false, score: score(30, 1) },
    ];
    for (const b of burst) sock.send(JSON.stringify(b));

    const expected = ['Wicket (3.3)', 'Four (3.4)', 'Six (3.5)', 'End of over 4'];
    await expect.poll(() => page.evaluate(() => window.__ann.length), { timeout: 8_000 }).toBe(expected.length);
    const ann = await page.evaluate(() => window.__ann);
    expect(ann.map((a) => a.text)).toEqual(expected);
    for (let i = 1; i < ann.length; i++) {
      const gap = ann[i].t - ann[i - 1].t;
      expect(gap).toBeGreaterThanOrEqual(900);
      expect(gap).toBeLessThanOrEqual(1500);
    }
    // Nothing further is announced after the queue drains.
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => window.__ann.length)).toBe(expected.length);
  });
});

test.describe('full flow', () => {
  test.use({ viewport: { width: 375, height: 700 } });

  test('U4b phone: list, match, every tab, sign up, predict or locked, chat, ask and the proof view', async ({ page, request }) => {
    test.setTimeout(30_000);
    const id = await firstMatchId(request);

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Matches' })).toBeVisible({ timeout: T });
    await page.locator(`main a[href="/matches/${encodeURIComponent(id)}"]`).click();
    await expect(page.getByTestId('score-block')).toBeVisible({ timeout: T });
    await expect.poll(() => ballItems(page).count(), { timeout: 20_000 }).toBeGreaterThanOrEqual(1);

    for (const name of ['Scorecard', 'Predict', 'Chat', 'Summary', 'Live']) {
      await page.getByRole('tab', { name }).click();
      await expect(page.getByRole('tab', { name, selected: true })).toBeVisible({ timeout: T });
      await expect(page.getByRole('tabpanel')).toBeVisible({ timeout: T });
    }

    await signUp(page, 'u4b');
    await page.goto(`/matches/${encodeURIComponent(id)}`);
    await expect.poll(() => ballItems(page).count(), { timeout: 20_000 }).toBeGreaterThanOrEqual(1);

    // Predict: pick a bucket when a window is open, otherwise the tab shows Locked.
    await page.getByRole('tab', { name: 'Predict' }).click();
    const status = page.getByTestId('predict-status');
    await expect(status).toHaveText(/\S/, { timeout: T });
    await expect(page.getByRole('group', { name: 'Runs in the over' })).toBeVisible({ timeout: T });
    const bucket = page.getByRole('group', { name: 'Runs in the over' }).getByRole('button').first();
    if (await bucket.isEnabled()) {
      await bucket.click();
      // The window can close between the check and the click; the app then shows Locked, which is also valid.
      await expect
        .poll(
          async () =>
            (await page.getByTestId('my-prediction').isVisible()) || (await status.textContent()) === 'Locked',
          { timeout: T },
        )
        .toBe(true);
    } else {
      await expect(status).toHaveText('Locked');
      await expect(state(page, 'locked')).toBeVisible({ timeout: T });
    }

    // Chat.
    await page.getByRole('tab', { name: 'Chat' }).click();
    const text = `hello from u4b ${Date.now()}`;
    await page.getByLabel('Message').fill(text);
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByTestId('chat-list')).toContainText(text, { timeout: T });

    // Ask (the floating assistant) and the proof view.
    await page.getByRole('button', { name: 'Ask the match' }).click();
    await expect(page.getByRole('dialog', { name: 'Ask the match' })).toBeVisible({ timeout: T });
    await page.getByLabel('Question').fill('what is the score');
    await page.getByRole('button', { name: 'Ask', exact: true }).click();
    const card = page.getByTestId('answer-card');
    await expect(card).toContainText(/\d+/, { timeout: T });
    await card.getByRole('button', { name: 'See the balls' }).click();
    await expect(page.getByTestId('proof-list')).toBeVisible({ timeout: T });
    await expect(page.locator('[data-testid="proof-list"] > li').first()).toBeVisible({ timeout: T });
  });
});
