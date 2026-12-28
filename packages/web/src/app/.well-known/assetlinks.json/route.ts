import { NextResponse } from 'next/server';
import { PLAY_APP_PACKAGE, parseFingerprints } from '@/lib/play-app-config';

/**
 * Digital Asset Links for the Google Play app (Trusted Web Activity).
 * Without a matching entry Chrome shows the URL bar inside the app.
 *
 * ANDROID_TWA_SHA256_FINGERPRINTS is read at runtime (no image rebuild): a
 * comma-separated list of SHA-256 certificate fingerprints, e.g. the Play App
 * Signing key and the upload key from Play Console > App integrity.
 */
export const dynamic = 'force-dynamic';

export function GET() {
  const fingerprints = parseFingerprints(process.env.ANDROID_TWA_SHA256_FINGERPRINTS);
  const body = fingerprints.length
    ? [
        {
          relation: ['delegate_permission/common.handle_all_urls'],
          target: {
            namespace: 'android_app',
            package_name: PLAY_APP_PACKAGE,
            sha256_cert_fingerprints: fingerprints,
          },
        },
      ]
    : [];
  return NextResponse.json(body, {
    headers: { 'Cache-Control': 'public, max-age=3600' },
  });
}
