import sitemap from './sitemap';
import { SITE_URL } from '@/lib/seo';

describe('sitemap', () => {
  const entries = sitemap();

  it('lists the products page with the full hreflang trio and x-default', () => {
    const products = entries.find((e) => e.url === `${SITE_URL}/products`);
    expect(products).toBeDefined();
    expect(products!.alternates?.languages).toEqual({
      'pl-PL': `${SITE_URL}/products`,
      'en-US': `${SITE_URL}/en/products`,
      'ru-RU': `${SITE_URL}/ru/products`,
      'x-default': `${SITE_URL}/products`,
    });
  });

  it('lists a Polish-only article once, with only pl-PL + x-default alternates', () => {
    const slug = 'eksiegowy-ai-google-play';
    const matches = entries.filter((e) => e.url.includes(`/blog/${slug}`));
    expect(matches).toHaveLength(1);
    expect(matches[0].url).toBe(`${SITE_URL}/blog/${slug}`);
    expect(matches[0].alternates?.languages).toEqual({
      'pl-PL': `${SITE_URL}/blog/${slug}`,
      'x-default': `${SITE_URL}/blog/${slug}`,
    });
  });
});
