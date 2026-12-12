'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import {
  getPushPreferences,
  getVapidPublicKey,
  PushDisabledError,
  sendTestPush,
  subscribePush,
  updatePushPreferences,
  type PushPreferences,
} from '@/lib/api/push';
import { toSubscriptionPayload, unsubscribeCurrentDevice } from '@/lib/push-device';
import { useInstallPrompt } from './useInstallPrompt';

export type PushStatus =
  | 'loading'
  | 'error'
  | 'unsupported'
  | 'needs-install' | 'denied' | 'off' | 'on' | 'disabled-server';

/** VAPID public keys are base64url; PushManager.subscribe needs raw bytes. */
function urlBase64ToUint8Array(base64Url: string): Uint8Array {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function hasPushApis(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    Boolean(navigator.serviceWorker) &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function usePushNotifications() {
  const { isIosSafari, isStandalone } = useInstallPrompt();
  const [status, setStatus] = useState<PushStatus>('loading');
  const [prefs, setPrefs] = useState<PushPreferences | undefined>(undefined);
  // Fetched by refresh() so enable() can call requestPermission() before any network call.
  const vapidKeyRef = useRef<string | null>(null);

  const loadPrefs = useCallback(async () => {
    try {
      setPrefs(await getPushPreferences());
    } catch {
      // preferences are secondary; leave as-is
    }
  }, []);

  const refresh = useCallback(
    async (isCancelled: () => boolean) => {
      const set = (s: PushStatus) => {
        if (!isCancelled()) setStatus(s);
      };
      // iOS Safari only exposes Web Push to installed PWAs.
      if (isIosSafari && !isStandalone) return set('needs-install');
      if (!hasPushApis()) return set('unsupported');
      if (Notification.permission === 'denied') return set('denied');
      try {
        // The SW is only registered in production builds; without one push can't work.
        const registration = await navigator.serviceWorker.getRegistration();
        if (!registration) return set('unsupported');
        vapidKeyRef.current = await getVapidPublicKey();
        const subscription = await registration.pushManager.getSubscription();
        if (isCancelled()) return;
        const on = Boolean(subscription) && Notification.permission === 'granted';
        set(on ? 'on' : 'off');
        if (on && subscription) {
          // Idempotent upsert: re-registers a subscription the server lost (pruned, other account).
          try {
            await subscribePush(toSubscriptionPayload(subscription));
          } catch (err) {
            console.error('Failed to re-register push subscription', err);
          }
          if (isCancelled()) return;
        }
        await loadPrefs();
      } catch (err) {
        set(err instanceof PushDisabledError ? 'disabled-server' : 'error');
      }
    },
    [isIosSafari, isStandalone, loadPrefs]
  );

  useEffect(() => {
    let cancelled = false;
    void refresh(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  const enable = useCallback(async () => {
    if (Notification.permission === 'denied') {
      setStatus('denied');
      return;
    }
    // iOS only shows the prompt when requestPermission() runs directly in the click handler,
    // so it must come before any awaited network call.
    const permission = await Notification.requestPermission();
    if (permission === 'denied') {
      setStatus('denied');
      return;
    }
    if (permission !== 'granted') {
      setStatus('off');
      return;
    }
    let publicKey = vapidKeyRef.current;
    if (!publicKey) {
      try {
        publicKey = await getVapidPublicKey();
        vapidKeyRef.current = publicKey;
      } catch (err) {
        setStatus(err instanceof PushDisabledError ? 'disabled-server' : 'error');
        return;
      }
    }
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) {
      setStatus('unsupported');
      return;
    }
    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey) as unknown as BufferSource,
    });
    await subscribePush(toSubscriptionPayload(subscription));
    setStatus('on');
    await loadPrefs();
  }, [loadPrefs]);

  const disable = useCallback(async () => {
    await unsubscribeCurrentDevice();
    setStatus('off');
    await loadPrefs();
  }, [loadPrefs]);

  const sendTest = useCallback(async (): Promise<'sent' | 'none' | 'rate-limited'> => {
    try {
      const sent = await sendTestPush();
      return sent > 0 ? 'sent' : 'none';
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 429) return 'rate-limited';
      throw err;
    }
  }, []);

  const updatePrefs = useCallback(
    async (patch: Partial<Pick<PushPreferences, 'enabled' | 'leadDays'>>) => {
      setPrefs(await updatePushPreferences(patch));
    },
    []
  );

  return { status, enable, disable, sendTest, prefs, updatePrefs };
}
