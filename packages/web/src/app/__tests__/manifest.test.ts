import manifest from '../manifest';

test('manifest is installable and opens the chat', () => {
  const m = manifest();
  expect(m.start_url).toBe('/chat?source=pwa');
  expect(m.id).toBe('/chat');
  expect(m.scope).toBe('/');
  expect(m.display).toBe('standalone');
  const sizes = (m.icons ?? []).map((i) => `${i.sizes}:${i.purpose}`);
  expect(sizes).toEqual(expect.arrayContaining(['192x192:any', '512x512:any', '512x512:maskable']));
  expect(m.shortcuts?.[0]?.url).toBe('/chat');
});

test('manifest names the Google Play app without hiding the PWA install', () => {
  const m = manifest();
  expect(m.related_applications).toEqual([
    {
      platform: 'play',
      url: 'https://play.google.com/store/apps/details?id=pl.eksiegowyai.twa',
      id: 'pl.eksiegowyai.twa',
    },
  ]);
  expect(m.prefer_related_applications).toBe(false);
});
