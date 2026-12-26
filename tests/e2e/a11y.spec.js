// Accessibility checks with axe-core (task 21.4; Requirements 16.1, 16.7, 16.8, 19.4).
// Test ID: A11Y-1 .. A11Y-4 (the original sheet defines no accessibility IDs, so these are new).
//   A11Y-1 public screens   (match list, sign in, sign up, 404, admin blocked view)
//   A11Y-2 match centre, five tabs, signed out
//   A11Y-3 match centre, five tabs, signed in as a throwaway fan
//   A11Y-4 profile (signed in)
// Every screen runs in light and dark themes (set through the `krikbuzz-theme` localStorage key before
// load) at a phone and a desktop viewport. axe runs with WCAG 2.0/2.1 A and AA tags; no rule is disabled.
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const THEMES = ['light', 'dark'];
const VIEWPORTS = [
  ['phone', { width: 375, height: 667 }],
  ['desktop', { width: 1280, height: 800 }],
];
const TABS = ['Live', 'Scorecard', 'Predict', 'Chat', 'Summary'];

// Throwaway fan, created once through the public sign-up API.
let session;
test.beforeAll(async ({ request }) => {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const res = await request.post('/api/auth/signup', {
    data: { email: `e2e-a11y-${stamp}@example.test`, password: 'A11y-fan-pass-123', name: 'A11y Fan' },
  });
  expect(res.ok()).toBe(true);
  const { token, user } = await res.json();
  session = { token, user };
});

async function prepare(page, theme, signedIn) {
  await page.addInitScript(
    ([t, s]) => {
      localStorage.setItem('krikbuzz-theme', t);
      if (s) localStorage.setItem('krikbuzz.auth', JSON.stringify(s));
    },
    [theme, signedIn ? session : null],
  );
}

async function scan(page, label) {
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const summary = results.violations.map((v) => ({
    rule: v.id,
    impact: v.impact,
    count: v.nodes.length,
    samples: v.nodes.slice(0, 3).map((n) => `${n.target.join(' ')} :: ${(n.any[0] || n.all[0] || n.none[0] || {}).message ?? ''}`),
  }));
  expect(summary, `axe violations on ${label}`).toEqual([]);
}

async function firstMatchId(request) {
  const res = await request.get('/api/matches');
  expect(res.ok()).toBe(true);
  const { matches } = await res.json();
  return String(matches[0].id ?? matches[0]._id);
}

for (const [vpName, viewport] of VIEWPORTS) {
  for (const theme of THEMES) {
    test.describe(`${vpName} ${theme}`, () => {
      test.use({ viewport, reducedMotion: 'reduce' });

      test(`A11Y-1 public screens have no axe violations (${vpName}, ${theme})`, async ({ page }) => {
        await prepare(page, theme, false);
        const screens = [
          ['/', () => expect(page.getByRole('heading', { name: 'Matches' })).toBeVisible()],
          ['/signin', () => expect(page.getByRole('button', { name: /sign in/i }).last()).toBeVisible()],
          ['/signup', () => expect(page.getByRole('button', { name: 'Create account' })).toBeVisible()],
          ['/admin', () => expect(page.locator('[data-state="blocked"]')).toBeVisible()],
          ['/no/such/page', () => expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()],
        ];
        for (const [path, ready] of screens) {
          await page.goto(path);
          await ready();
          await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
          await scan(page, `${path} (${vpName}, ${theme})`);
        }
      });

      for (const [id, signedIn] of [
        ['A11Y-2', false],
        ['A11Y-3', true],
      ]) {
        test(`${id} match centre tabs have no axe violations, ${signedIn ? 'signed in' : 'signed out'} (${vpName}, ${theme})`, async ({
          page,
          request,
        }) => {
          await prepare(page, theme, signedIn);
          const matchId = await firstMatchId(request);
          await page.goto(`/matches/${encodeURIComponent(matchId)}`);
          await expect(page.getByTestId('score-block')).toBeVisible();
          await expect.poll(() => page.locator('[data-testid="ball-list"] > li').count(), { timeout: 45_000 }).toBeGreaterThanOrEqual(1);
          for (const tab of TABS) {
            await page.getByRole('tab', { name: tab }).click();
            await expect(page.getByRole('tab', { name: tab, selected: true })).toBeVisible();
            await expect(page.getByRole('tabpanel')).toBeVisible();
            await scan(page, `match centre / ${tab} (${vpName}, ${theme}, ${signedIn ? 'in' : 'out'})`);
          }
          // The floating "Ask the match" assistant, open.
          await page.getByRole('button', { name: 'Ask the match' }).click();
          await expect(page.getByRole('dialog', { name: 'Ask the match' })).toBeVisible();
          await scan(page, `match centre / assistant (${vpName}, ${theme}, ${signedIn ? 'in' : 'out'})`);
        });
      }

      test(`A11Y-4 profile has no axe violations (${vpName}, ${theme})`, async ({ page }) => {
        await prepare(page, theme, true);
        await page.goto('/profile');
        await expect(page.getByRole('heading', { name: /profile/i }).first()).toBeVisible();
        await scan(page, `/profile (${vpName}, ${theme})`);
      });
    });
  }
}
