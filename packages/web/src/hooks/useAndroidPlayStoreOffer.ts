'use client';

import { useEffect, useState } from 'react';
import { isAndroidUserAgent } from '@/lib/app-links';
import { usePlayApp } from '@/lib/play-app';

/**
 * True in an Android browser, where the Google Play app is the install route
 * instead of the PWA. False inside the Play app itself, on the server and
 * during the first client render (hydration-safe).
 */
export function useAndroidPlayStoreOffer(): boolean {
  const playApp = usePlayApp();
  const [android, setAndroid] = useState(false);
  useEffect(() => {
    setAndroid(isAndroidUserAgent(navigator.userAgent));
  }, []);
  return android && !playApp;
}
