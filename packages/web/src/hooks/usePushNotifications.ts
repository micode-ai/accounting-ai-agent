'use client';
import { useCallback, useEffect, useState } from 'react';
import {
  getPushPreferences,
  getVapidPublicKey,
  PushDisabledError,
  sendTestPush,
  subscribePush,
  unsubscribePush,
  updatePushPreferences,
  type PushPreferences,
} from '@/lib/api/push';
import { useInstallPrompt } from './useInstallPrompt';

export type PushStatus = 'unsupported' | 'needs-install' | 'denied' | 'off' | 'on' | 'disabled-server';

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
  const [status, setStatus] = useState<PushStatus>('unsupported');
  const [prefs, setPrefs] = useState<PushPreferences | undefined>(undefined);

  const loadPrefs = useCallback(async () => {
    try {
      setPrefs(await getPushPreferences());
    } catch {
      // preferences are secondary; leave as-is
    }
  }, []);

  const refresh = useCallback(async () => {
    // iOS Safari only exposes Web Push to installed PWAs.
    if (isIosSafari && !isStandalone) {
      setStatus('needs-install');
      return;
    }
    if (!hasPushApis()) {
      setStatus('unsupported');
      return;
    }
    if (Notification.permission === 'denied') {
      setStatus('denied');
      return;
    }
    // The SW is only registered in production builds; without one push can't work.
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) {
      setStatus('unsupported');
      return;
    }
    try {
      await getVapidPublicKey();
    } catch (err) {
      if (err instanceof PushDisabledError) {
        setStatus('disabled-server');
        return;
      }
      setStatus('unsupported');
      return;
    }
    const subscription = await registration.pushManager.getSubscription();
    setStatus(subscription && Notification.permission === 'granted' ? 'on' : 'off');
    await loadPrefs();
  }, [isIosSafari, isStandalone, loadPrefs]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const enable = useCallback(async () => {
    if (Notification.permission === 'denied') {
      setStatus('denied');
      return;
    }
    let publicKey: string;
    try {
      publicKey = await getVapidPublicKey();
    } catch (err) {
      setStatus(err instanceof PushDisabledError ? 'disabled-server' : 'unsupported');
      return;
    }
    const permission = await Notification.requestPermission();
    if (permission === 'denied') {
      setStatus('denied');
      return;
    }
    if (permission !== 'granted') {
      setStatus('off');
      return;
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
    const json = subscription.toJSON();
    await subscribePush({
      endpoint: json.endpoint as string,
      keys: json.keys as { p256dh: string; auth: string },
      userAgent: navigator.userAgent,
    });
    setStatus('on');
    await loadPrefs();
  }, [loadPrefs]);

  const disable = useCallback(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    if (subscription) {
      const { endpoint } = subscription;
      await subscription.unsubscribe();
      await unsubscribePush(endpoint);
    }
    setStatus('off');
    await loadPrefs();
  }, [loadPrefs]);

  const sendTest = useCallback(async () => {
    await sendTestPush();
  }, []);

  const updatePrefs = useCallback(
    async (patch: Partial<Pick<PushPreferences, 'enabled' | 'leadDays'>>) => {
      setPrefs(await updatePushPreferences(patch));
    },
    []
  );

  return { status, enable, disable, sendTest, prefs, updatePrefs };
}
