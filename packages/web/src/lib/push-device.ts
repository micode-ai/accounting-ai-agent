import { unsubscribePush, type PushSubscriptionPayload } from '@/lib/api/push';

/** Server limit for the stored user agent; longer strings are cut, never rejected. */
export const MAX_USER_AGENT_LENGTH = 512;

export function toSubscriptionPayload(subscription: PushSubscription): PushSubscriptionPayload {
  const json = subscription.toJSON();
  return {
    endpoint: json.endpoint as string,
    keys: json.keys as { p256dh: string; auth: string },
    userAgent: navigator.userAgent.slice(0, MAX_USER_AGENT_LENGTH),
  };
}

async function getCurrentSubscription(): Promise<PushSubscription | null> {
  if (typeof navigator === 'undefined' || !navigator.serviceWorker) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/**
 * Removes this device's push subscription locally and on the server. The server DELETE is
 * best effort (the server prunes dead endpoints itself). Returns false when there was none.
 */
export async function unsubscribeCurrentDevice(): Promise<boolean> {
  const subscription = await getCurrentSubscription();
  if (!subscription) return false;
  const { endpoint } = subscription;
  await subscription.unsubscribe();
  try {
    await unsubscribePush(endpoint);
  } catch (err) {
    console.error('Failed to remove push subscription on server', err);
  }
  return true;
}

/**
 * Sign-out cleanup: stop this device receiving the old account's reminders. Never throws and
 * never waits longer than `timeoutMs`, so it can not block logout.
 */
export async function unsubscribeCurrentDeviceOnLogout(timeoutMs = 3000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      unsubscribeCurrentDevice(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } catch (err) {
    console.error('Push cleanup on logout failed', err);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
