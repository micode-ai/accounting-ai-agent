import type { MetadataRoute } from 'next';
import { SITE_NAME } from '@/lib/seo';
import { PLAY_STORE_URL } from '@/lib/app-links';
import { PLAY_APP_PACKAGE } from '@/lib/play-app-config';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: `${SITE_NAME} — AI dla księgowości`,
    short_name: SITE_NAME,
    description:
      'Asystent księgowy oparty na AI dla polskich firm. Integracja z wFirma i KSeF.',
    id: '/chat',
    start_url: '/chat?source=pwa',
    scope: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#2563eb',
    lang: 'pl',
    icons: [
      { src: '/icons/icon-192.png', type: 'image/png', sizes: '192x192', purpose: 'any' },
      { src: '/icons/icon-512.png', type: 'image/png', sizes: '512x512', purpose: 'any' },
      { src: '/icons/icon-maskable-512.png', type: 'image/png', sizes: '512x512', purpose: 'maskable' },
      { src: '/logo.svg', type: 'image/svg+xml', sizes: 'any', purpose: 'any' },
    ],
    shortcuts: [{ name: 'New chat', url: '/chat' }],
    // Declares the Google Play app as the native version of this site. Not
    // preferred: the PWA stays installable on iOS and desktop.
    related_applications: [{ platform: 'play', url: PLAY_STORE_URL, id: PLAY_APP_PACKAGE }],
    prefer_related_applications: false,
  };
}
