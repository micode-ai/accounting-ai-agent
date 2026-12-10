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
