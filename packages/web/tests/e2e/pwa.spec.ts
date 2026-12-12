import { test, expect } from '@playwright/test';

// These assertions need a production build (`next build && next start`);
// the service worker is only registered/served meaningfully there.
test.describe('PWA assets', () => {
  test('serves the web app manifest with the PWA start_url', async ({ request }) => {
    const res = await request.get('/manifest.webmanifest');
    expect(res.status()).toBe(200);
    const manifest = await res.json();
    expect(manifest.start_url).toBe('/chat?source=pwa');
  });

  test('serves sw.js uncached', async ({ request }) => {
    const res = await request.get('/sw.js');
    expect(res.status()).toBe(200);
    expect(res.headers()['cache-control']).toContain('no-cache');
  });

  test('serves the offline fallback page', async ({ request }) => {
    const res = await request.get('/offline.html');
    expect(res.status()).toBe(200);
  });
});
