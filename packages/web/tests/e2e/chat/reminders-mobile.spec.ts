import { test, expect, Page, Route } from '@playwright/test';
import { dismissCookieBanner } from '../helpers/test-utils';

/**
 * Reminders list at phone width (390px): no horizontal overflow, actions reachable.
 * Backend fully mocked with page.route.
 */

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const today = new Date();
const iso = (offset: number) => {
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const reminders = {
  items: [
    { key: 'tax:vat-7-a', kind: 'tax', ruleGroup: 'vat-7', title: 'VAT-7 (JPK_V7M) declaration and payment for the previous month', date: iso(-2), daysUntil: -2, urgency: 'overdue', status: 'open', canOptOut: true },
    { key: 'tax:zus-a', kind: 'tax', ruleGroup: 'zus', title: 'ZUS contributions', date: iso(3), daysUntil: 3, urgency: 'urgent', status: 'suggested', canOptOut: true,
      evidence: { accountId: 'a', externalId: 'e', amount: 1773.96, currency: 'PLN', date: iso(-1), text: 'ZUS składki' } },
    { key: 'custom:11111111-1111-4111-8111-111111111111', kind: 'custom', customId: '11111111-1111-4111-8111-111111111111', title: 'Pay office rent to the landlord with a very long description that keeps going', date: iso(6), daysUntil: 6, urgency: 'soon', status: 'open', canOptOut: false, repeat: 'monthly' },
    { key: 'tax:pit-4-a', kind: 'tax', ruleGroup: 'pit-4', title: 'PIT-4 advance payment', date: iso(10), daysUntil: 10, urgency: 'normal', status: 'paid', statusSource: 'ai_budget', canOptOut: true,
      evidence: { accountId: 'a', externalId: 'f', amount: 812, currency: 'PLN', date: iso(-3), text: '/TI/N1234567890/OKR/26M11/SFP/PIT4/' } },
  ],
  hidden: [{ ruleGroup: 'cit', label: 'CIT' }],
  hints: [{ key: 'not-vat-payer' }],
};

async function mockBackend(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('token', 'e2e-token');
    localStorage.setItem('refreshToken', 'e2e-refresh');
    localStorage.setItem('locale', 'en');
  });
  await page.route('**/api/**', (route) => json(route, 200, { success: true, data: [] }));
  await page.route('**/api/reminders**', (route) => json(route, 200, { success: true, data: reminders }));
  await page.route('**/api/auth/me', (route) =>
    json(route, 200, {
      success: true,
      data: {
        id: 'u1', email: 'e2e@example.com', firstName: 'E2E', lastName: 'User', locale: 'en', role: 'USER',
        hasGoogleAuth: false, company: null, organizationId: null, orgRole: 'member', orgMembershipStatus: 'active',
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      },
    }),
  );
  await page.route('**/health', (route) =>
    json(route, 200, { status: 'ok', timestamp: new Date().toISOString(), uptimeSeconds: 1, checks: {}, integrations: {} }),
  );
}

test.use({ viewport: { width: 390, height: 844 } });

test('reminders list fits a 390px screen', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/chat');
  await dismissCookieBanner(page);

  // Sidebar is an off-canvas drawer on phones: open it with the header menu button (lg:hidden).
  await page.locator('button:has(svg.lucide-menu)').first().click();
  await expect(page.getByText('Pay office rent', { exact: false }).first()).toBeVisible();
  await page.screenshot({ path: 'test-results/reminders-390-chat.png', fullPage: false });

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  // Open the "more actions" menu of the custom reminder; menu must stay inside the viewport.
  await page.getByRole('button', { name: /More actions for Pay office rent/i }).click();
  await page.screenshot({ path: 'test-results/reminders-390-menu.png', fullPage: false });
  const overflowMenu = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflowMenu).toBeLessThanOrEqual(0);
});

test('dashboard reminders card fits a 390px screen', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/dashboard');
  await dismissCookieBanner(page);
  await expect(page.getByText('Pay office rent', { exact: false }).first()).toBeVisible({ timeout: 30000 });
  await page.getByText('Pay office rent', { exact: false }).first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/reminders-390-dashboard.png', fullPage: false });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
