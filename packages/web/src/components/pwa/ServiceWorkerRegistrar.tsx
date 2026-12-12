'use client';

import { useEffect } from 'react';

/**
 * Registers the push/offline service worker. Production only, so the dev
 * server never gets a stale worker. Resolves to null when unsupported,
 * outside production, or when registration fails.
 */
export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (
    process.env.NODE_ENV !== 'production' ||
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator) ||
    !navigator.serviceWorker
  ) {
    return null;
  }
  try {
    return await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  } catch {
    return null;
  }
}

export function ServiceWorkerRegistrar() {
  useEffect(() => {
    void registerServiceWorker();
  }, []);
  return null;
}
