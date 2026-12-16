import { MOBILE_APPLICATION_JSONLD, SOFTWARE_APPLICATION_JSONLD } from './seo';
import { PLAY_STORE_URL } from './app-links';

describe('MOBILE_APPLICATION_JSONLD', () => {
  it('describes the Android app on Google Play', () => {
    expect(MOBILE_APPLICATION_JSONLD).toMatchObject({
      '@context': 'https://schema.org',
      '@type': 'MobileApplication',
      name: 'eKsięgowy AI: księgowość, KSeF',
      operatingSystem: 'ANDROID',
      applicationCategory: 'BusinessApplication',
      installUrl: PLAY_STORE_URL,
      downloadUrl: PLAY_STORE_URL,
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'PLN' },
    });
  });

  it('never claims ratings or reviews', () => {
    expect(MOBILE_APPLICATION_JSONLD).not.toHaveProperty('aggregateRating');
    expect(MOBILE_APPLICATION_JSONLD).not.toHaveProperty('review');
  });

  it('leaves the web SoftwareApplication entry as the web app', () => {
    expect(SOFTWARE_APPLICATION_JSONLD.operatingSystem).toBe('Web');
  });
});
