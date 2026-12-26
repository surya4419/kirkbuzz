// Playwright tests U1-U5 (Phase 4 part). The spec has no separate test sheet for U1-U5, so the cases
// are mapped from tasks 9.10 / design.md as:
//   U1 sticky score block + Over_Tape chips      (Req 15.2, 15.3)
//   U2 tab keyboard use + skip link focus move   (Req 15.4, 16.1, 16.3)
//   U3 "N new balls" control + "Catch me up"     (Req 15.10, 15.11, 15.13)
//   U4 guest viewing of matches, scorecard, balls (Req 6.13, 15.7)
//   U5 404 screen + blocked screen at /admin     (Req 15.8, 16.2)
import { test, expect } from '@playwright/test';

const PHONE = { width: 375, height: 667 };
const DESKTOP = { width: 1280, height: 800 };

async function firstMatchId(request) {
  const res = await request.get('/api/matches');
  expect(res.ok()).toBe(true);
  const { matches } = await res.json();
  expect(matches.length).toBeGreaterThan(0);
  return String(matches[0].id ?? matches[0]._id);
}

// Ball rows carry data-seq; "End of over" dividers are list items too.
const ballItems = (page) => page.locator('[data-testid="ball-list"] > li[data-seq]');
// The Live tab renders at most the newest 200 balls, so the count can saturate. The newest seq keeps growing.
const newestSeq = (page) => ballItems(page).first().getAttribute('data-seq').then(Number); // newest first

async function openMatch(page, request, minBalls = 1) {
  const id = await firstMatchId(request);
  await page.goto(`/matches/${encodeURIComponent(id)}`);
  await expect(page.getByTestId('score-block')).toBeVisible();
  await expect.poll(() => ballItems(page).count(), { timeout: 45_000 }).toBeGreaterThanOrEqual(minBalls);
  return id;
}

for (const [label, viewport] of [['phone', PHONE], ['desktop', DESKTOP]]) {
  test.describe(`${label} viewport`, () => {
    test.use({ viewport });

    test(`U1 score block is sticky and Over_Tape has one chip per delivery of the current over (${label})`, async ({ page, request }) => {
      // Enough balls to make the page scroll on a phone.
      await openMatch(page, request, viewport.width < 500 ? 6 : 1);

      const block = page.getByTestId('score-block');
      await expect(block).toHaveCSS('position', 'sticky');
      await expect(block).toContainText(/\d+\/\d+/);

      // Make sure the page can scroll so stickiness is actually exercised.
      // The spacer is injected into React-owned DOM, so it is re-checked on every poll and the scroll is
      // retried: a re-render of the match section between the injection and the scroll would otherwise
      // leave the page too short to scroll.
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const sec = document.querySelector('section[aria-labelledby="mc-h"]');
              if (sec && !sec.querySelector('[data-e2e-spacer]')) {
                const spacer = document.createElement('div');
                spacer.style.height = '1500px';
                spacer.setAttribute('data-e2e-spacer', '1');
                sec.appendChild(spacer);
              }
              window.scrollTo(0, 600);
              return window.scrollY;
            }),
          { timeout: 10_000 },
        )
        .toBeGreaterThan(300);
      const box = await block.boundingBox();
      expect(Math.abs(box.y)).toBeLessThanOrEqual(1);

      // Over tape: chips equal the deliveries of the newest ball's over, in order, each labelled.
      const result = () =>
        page.evaluate(() => {
          const tape = [...document.querySelectorAll('[data-testid="over-tape"] > li')].map((li) => li.getAttribute('aria-label'));
          const list = [...document.querySelectorAll('[data-testid="ball-list"] > li[data-seq]')];
          // Newest first: the leading run of rows is the current over (the list spans both innings).
          const newestLabel = list.length ? list[0].querySelector('[aria-label]').getAttribute('aria-label') : '';
          const over = /^Over (\d+)\./.exec(newestLabel)?.[1];
          const labels = list.map((li) => li.querySelector('[aria-label]').getAttribute('aria-label'));
          const inOver = [];
          for (let i = 0; i < labels.length && new RegExp(`^Over ${over}\\.`).test(labels[i]); i++) inOver.unshift(labels[i]);
          return { tape, inOver };
        });
      await expect
        .poll(async () => {
          const r = await result();
          return JSON.stringify(r.tape) === JSON.stringify(r.inOver) && r.tape.length >= 1;
        })
        .toBe(true);
      const r = await result();
      for (const l of r.tape) expect(l).toMatch(/^Over \d+\.\d+, /);
      await expect(page.locator('[data-testid="over-tape"] > li').first().locator('[aria-hidden="true"]')).toHaveText(/^(0|[1-6]|W|Wd|Nb|B)$/);
    });
  });
}

test.describe('keyboard', () => {
  test.use({ viewport: DESKTOP });

  test('U2 tabs follow arrow, Home and End keys with wrap-around and roving tabindex', async ({ page, request }) => {
    await openMatch(page, request);
    const tabs = page.getByRole('tab');
    await expect(tabs).toHaveText(['Live', 'Scorecard', 'Predict', 'Chat', 'Summary']);
    await tabs.nth(0).focus();

    const expectSelected = async (name) => {
      await expect(page.getByRole('tab', { name, selected: true })).toBeFocused();
      await expect(page.getByRole('tab', { name })).toHaveAttribute('tabindex', '0');
      await expect(page.getByRole('tabpanel')).toHaveCount(1); // only one visible panel
    };

    await page.keyboard.press('ArrowRight');
    await expectSelected('Scorecard');
    await page.keyboard.press('End');
    await expectSelected('Summary');
    await page.keyboard.press('ArrowRight');
    await expectSelected('Live');
    await page.keyboard.press('ArrowLeft');
    await expectSelected('Summary');
    await page.keyboard.press('ArrowLeft');
    await expectSelected('Chat');
    await page.keyboard.press('Home');
    await expectSelected('Live');
    await expect(page.locator('[role="tab"][tabindex="-1"]')).toHaveCount(4);
  });

  test('U2 the assistant button opens "Ask the match" by keyboard, focuses the question, Escape closes it', async ({ page, request }) => {
    await openMatch(page, request);
    const button = page.getByRole('button', { name: 'Ask the match' });
    await expect(button).toBeVisible();
    await button.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Ask the match' });
    await expect(dialog).toBeVisible();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(button).toBeFocused();
  });

  test('U2 skip link is first focusable and moves focus to #main', async ({ page }) => {
    await page.goto('/');
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to main content' });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main')).toBeFocused();
    await expect(page.locator('main#main')).toHaveCount(1);
  });
});

test.describe('live tab controls', () => {
  test.use({ viewport: { width: 375, height: 500 } });

  test('U3 "N new balls" control appears when scrolled away from the newest ball and jumps back to it', async ({ page, request }) => {
    await openMatch(page, request, 6);
    const list = page.getByTestId('ball-list');
    await expect
      .poll(() => list.evaluate((el) => el.scrollHeight > el.clientHeight + 100), { timeout: 45_000 })
      .toBe(true);

    await expect(page.getByTestId('new-balls')).toHaveCount(0); // following the newest ball
    await list.evaluate((el) => (el.scrollTop = el.scrollHeight)); // newest is at the top; go far below it

    const control = page.getByTestId('new-balls');
    await expect(control).toBeVisible({ timeout: 20_000 });
    await expect(control).toHaveText(/^\d+ new balls?$/);

    await control.click();
    await expect
      .poll(() => list.evaluate((el) => el.scrollTop), { timeout: 500 })
      .toBeLessThanOrEqual(80);
    await expect(page.getByTestId('new-balls')).toHaveCount(0);
  });

  test('U3 "Catch me up" banner shows after 60 s away with missed balls and can be dismissed', async ({ page, request }) => {
    // Skew Date.now so a 60 s absence does not need a real minute. Production code is untouched.
    await page.addInitScript(() => {
      window.__skew = 0;
      const real = Date.now.bind(Date);
      Date.now = () => real() + window.__skew;
    });
    await openMatch(page, request, 2);
    const setVis = (state) =>
      page.evaluate((s) => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
        document.dispatchEvent(new Event('visibilitychange'));
      }, state);

    // A short absence with a missed ball shows nothing.
    await setVis('hidden');
    let before = await newestSeq(page);
    await expect.poll(() => newestSeq(page), { timeout: 20_000 }).toBeGreaterThan(before);
    await setVis('visible');
    await expect(page.getByTestId('catch-up')).toHaveCount(0);

    // A 60 s absence with at least one missed ball shows the banner.
    await setVis('hidden');
    before = await newestSeq(page);
    await expect.poll(() => newestSeq(page), { timeout: 20_000 }).toBeGreaterThan(before);
    await page.evaluate(() => (window.__skew += 61_000));
    await setVis('visible');
    const banner = page.getByTestId('catch-up');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Catch me up');
    await expect(banner).toContainText(/You missed \d+ balls?\. Score now \d+\/\d+ after [\d.]+ overs\./);
    await banner.getByRole('button', { name: 'Dismiss' }).click();
    await expect(banner).toHaveCount(0);
  });
});

test.describe('guest', () => {
  test.use({ viewport: PHONE });

  test('U4 guest can view the match list, scorecard and balls without signing in', async ({ page, request }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Matches' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Admin' })).toHaveCount(0);

    const id = await firstMatchId(request);
    await page.locator(`main a[href="/matches/${encodeURIComponent(id)}"]`).click();
    await expect(page).toHaveURL(new RegExp(`/matches/${id}$`));
    await expect.poll(() => ballItems(page).count(), { timeout: 45_000 }).toBeGreaterThanOrEqual(1);
    await expect(page.locator('[data-testid="ball-list"] li').first()).toContainText(/\d+\.\d+/);

    await page.getByRole('tab', { name: 'Scorecard' }).click();
    // One card per innings; during innings 2 each heading appears twice.
    await expect(page.getByRole('heading', { name: 'Batting' }).first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Bowling' }).first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Extras' }).first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Fall of wickets' }).first()).toBeVisible();
    await expect(page).not.toHaveURL(/signin/);
  });
});

test.describe('state screens', () => {
  test.use({ viewport: PHONE });

  test('U5 unknown route shows the 404 screen with a control back to the match list', async ({ page }) => {
    await page.goto('/no/such/page');
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await page.getByRole('link', { name: 'Back to matches' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { name: 'Matches' })).toBeVisible();
  });

  test('U5 unknown match id shows an error state that links back to matches', async ({ page }) => {
    await page.goto('/matches/does-not-exist');
    await expect(page.locator('[data-state="error"]')).toContainText('Match not found');
    await expect(page.getByRole('link', { name: 'Back to matches' })).toBeVisible();
  });

  test('U5 guest and non-admin users see the blocked screen at /admin and no Admin link', async ({ page }) => {
    await page.goto('/admin');
    const blocked = page.locator('[data-state="blocked"]');
    await expect(blocked).toBeVisible();
    await expect(blocked).toContainText('You need an admin account to view this');
    await expect(page.getByRole('button', { name: /Simulate/ })).toHaveCount(0);

    // Sign up as a fan through the UI, then open /admin again.
    const email = `u5-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
    await page.goto('/signup');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel(/^Password/).fill('correct-horse-9');
    await page.getByLabel(/^Name/).fill('U5 Fan');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('link', { name: 'Profile' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Admin' })).toHaveCount(0);

    await page.goto('/admin');
    await expect(page.locator('[data-state="blocked"]')).toContainText('You need an admin account to view this');
    await expect(page.getByRole('button', { name: /Simulate/ })).toHaveCount(0);
  });
});
