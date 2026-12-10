import { renderHook, act, waitFor } from '@testing-library/react';
import { usePushNotifications } from '../usePushNotifications';
import * as pushApi from '@/lib/api/push';
import { useInstallPrompt } from '../useInstallPrompt';

jest.mock('../useInstallPrompt', () => ({ useInstallPrompt: jest.fn() }));
jest.mock('@/lib/api/push', () => {
  const actual = jest.requireActual('@/lib/api/push');
  return {
    PushDisabledError: actual.PushDisabledError,
    getVapidPublicKey: jest.fn(),
    subscribePush: jest.fn(),
    unsubscribePush: jest.fn(),
    sendTestPush: jest.fn(),
    getPushPreferences: jest.fn(),
    updatePushPreferences: jest.fn(),
  };
});

const api = pushApi as jest.Mocked<typeof pushApi>;
const mockInstall = useInstallPrompt as jest.Mock;

const PREFS = { enabled: true, leadDays: 3 as const, devices: 1 };
const VAPID_KEY = 'AQAB'; // base64url for bytes [1, 0, 1]

let subscription: { endpoint: string; unsubscribe: jest.Mock; toJSON: jest.Mock } | null;
let pushManager: { getSubscription: jest.Mock; subscribe: jest.Mock };
let requestPermission: jest.Mock;

function setup({
  permission = 'default',
  registration = true,
}: { permission?: NotificationPermission; registration?: boolean } = {}) {
  subscription = null;
  pushManager = {
    getSubscription: jest.fn().mockImplementation(async () => subscription),
    subscribe: jest.fn().mockImplementation(async () => {
      subscription = {
        endpoint: 'https://push.example/abc',
        unsubscribe: jest.fn().mockResolvedValue(true),
        toJSON: jest.fn().mockReturnValue({
          endpoint: 'https://push.example/abc',
          keys: { p256dh: 'p', auth: 'a' },
        }),
      };
      return subscription;
    }),
  };
  requestPermission = jest.fn().mockResolvedValue('granted');
  Object.defineProperty(navigator, 'serviceWorker', {
    value: { getRegistration: jest.fn().mockResolvedValue(registration ? { pushManager } : undefined) },
    configurable: true,
  });
  (window as unknown as { PushManager: unknown }).PushManager = function PushManager() {};
  (window as unknown as { Notification: unknown }).Notification = { permission, requestPermission };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockInstall.mockReturnValue({ canPrompt: false, isIosSafari: false, isStandalone: false, promptInstall: jest.fn() });
  api.getVapidPublicKey.mockResolvedValue(VAPID_KEY);
  api.getPushPreferences.mockResolvedValue(PREFS);
  api.subscribePush.mockResolvedValue(undefined);
  api.unsubscribePush.mockResolvedValue(undefined);
  setup();
});

describe('usePushNotifications', () => {
  it('status is needs-install on iOS Safari not standalone', async () => {
    mockInstall.mockReturnValue({ canPrompt: false, isIosSafari: true, isStandalone: false, promptInstall: jest.fn() });
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.status).toBe('needs-install'));
  });

  it("status is denied when Notification.permission === 'denied' and enable() does not call requestPermission", async () => {
    setup({ permission: 'denied' });
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.status).toBe('denied'));
    await act(async () => {
      await result.current.enable();
    });
    expect(requestPermission).not.toHaveBeenCalled();
    expect(result.current.status).toBe('denied');
  });

  it('status is loading initially, then unsupported when there is no service worker registration', async () => {
    setup({ registration: false });
    const { result } = renderHook(() => usePushNotifications());
    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('unsupported'));
    expect(navigator.serviceWorker.getRegistration).toHaveBeenCalled();
    expect(api.getVapidPublicKey).not.toHaveBeenCalled();
  });

  it('status is error on a non-503 VAPID failure', async () => {
    api.getVapidPublicKey.mockRejectedValue(new Error('network'));
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.status).toBe('error'));
  });

  it('ignores a stale refresh result after unmount', async () => {
    let resolveKey: (k: string) => void = () => {};
    api.getVapidPublicKey.mockReturnValue(new Promise((r) => (resolveKey = r)));
    const { result, unmount } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(api.getVapidPublicKey).toHaveBeenCalled());
    unmount();
    await act(async () => {
      resolveKey(VAPID_KEY);
    });
    expect(result.current.status).toBe('loading');
    expect(api.getPushPreferences).not.toHaveBeenCalled();
  });

  it('does not request permission on mount', async () => {
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.status).toBe('off'));
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it('enable() requests permission, subscribes with the API key and POSTs the subscription', async () => {
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.status).toBe('off'));
    expect(requestPermission).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.enable();
    });

    expect(requestPermission).toHaveBeenCalledTimes(1);
    const opts = pushManager.subscribe.mock.calls[0][0];
    expect(opts.userVisibleOnly).toBe(true);
    expect(Array.from(opts.applicationServerKey as Uint8Array)).toEqual([1, 0, 1]);
    expect(api.subscribePush).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: 'https://push.example/abc',
        keys: { p256dh: 'p', auth: 'a' },
      })
    );
    expect(result.current.status).toBe('on');
    expect(result.current.prefs).toEqual(PREFS);
  });

  it('enable() calls requestPermission before any network call and reuses the VAPID key from refresh()', async () => {
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.status).toBe('off'));
    expect(api.getVapidPublicKey).toHaveBeenCalledTimes(1);
    api.getVapidPublicKey.mockClear();
    api.getPushPreferences.mockClear();

    await act(async () => {
      await result.current.enable();
    });

    expect(api.getVapidPublicKey).not.toHaveBeenCalled();
    const firstNetworkCall = Math.min(...api.subscribePush.mock.invocationCallOrder, ...api.getPushPreferences.mock.invocationCallOrder);
    expect(requestPermission.mock.invocationCallOrder[0]).toBeLessThan(firstNetworkCall);
    expect(result.current.status).toBe('on');
  });

  it('enable() fetches the VAPID key only after requestPermission when refresh() did not cache it', async () => {
    api.getVapidPublicKey.mockRejectedValueOnce(new Error('network'));
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.status).toBe('error'));
    api.getVapidPublicKey.mockClear();

    await act(async () => {
      await result.current.enable();
    });

    expect(api.getVapidPublicKey).toHaveBeenCalledTimes(1);
    expect(requestPermission.mock.invocationCallOrder[0]).toBeLessThan(api.getVapidPublicKey.mock.invocationCallOrder[0]);
    expect(result.current.status).toBe('on');
  });

  it('enable() truncates a long user agent to 512 characters', async () => {
    // Own property shadows jsdom's Navigator.prototype getter; deleting it restores the default.
    Object.defineProperty(navigator, 'userAgent', { value: 'U'.repeat(2000), configurable: true });
    try {
      const { result } = renderHook(() => usePushNotifications());
      await waitFor(() => expect(result.current.status).toBe('off'));
      await act(async () => {
        await result.current.enable();
      });
      expect(api.subscribePush.mock.calls[0][0].userAgent).toBe('U'.repeat(512));
    } finally {
      delete (navigator as unknown as { userAgent?: string }).userAgent;
    }
  });

  it('refresh() re-POSTs an existing local subscription (idempotent upsert)', async () => {
    setup({ permission: 'granted' });
    await pushManager.subscribe();
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.status).toBe('on'));
    await waitFor(() => expect(api.subscribePush).toHaveBeenCalledTimes(1));
    expect(api.subscribePush).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: 'https://push.example/abc', keys: { p256dh: 'p', auth: 'a' } })
    );
    await waitFor(() => expect(result.current.prefs).toEqual(PREFS));
  });

  it('refresh() keeps status on and logs when the re-POST fails', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    setup({ permission: 'granted' });
    await pushManager.subscribe();
    api.subscribePush.mockRejectedValue(new Error('500'));
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(result.current.status).toBe('on');
    spy.mockRestore();
  });

  it('refresh() does not POST when there is no local subscription', async () => {
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.status).toBe('off'));
    expect(api.subscribePush).not.toHaveBeenCalled();
  });

  it('disable() unsubscribes and DELETEs the endpoint', async () => {
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.status).toBe('off'));
    await act(async () => {
      await result.current.enable();
    });
    const sub = subscription!;

    await act(async () => {
      await result.current.disable();
    });

    expect(sub.unsubscribe).toHaveBeenCalled();
    expect(api.unsubscribePush).toHaveBeenCalledWith('https://push.example/abc');
    expect(result.current.status).toBe('off');
  });

  it('disable() still ends in off when the server DELETE fails', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.status).toBe('off'));
    await act(async () => {
      await result.current.enable();
    });
    api.unsubscribePush.mockRejectedValue(new Error('500'));
    await act(async () => {
      await result.current.disable();
    });
    expect(result.current.status).toBe('off');
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it('status is on when already subscribed with granted permission', async () => {
    setup({ permission: 'granted' });
    await pushManager.subscribe();
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.status).toBe('on'));
  });

  it('status is disabled-server on 503', async () => {
    api.getVapidPublicKey.mockRejectedValue(new pushApi.PushDisabledError());
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.status).toBe('disabled-server'));
  });

  it('updatePrefs stores the server response', async () => {
    api.updatePushPreferences.mockResolvedValue({ ...PREFS, leadDays: 7 });
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.status).toBe('off'));
    await act(async () => {
      await result.current.updatePrefs({ leadDays: 7 });
    });
    expect(api.updatePushPreferences).toHaveBeenCalledWith({ leadDays: 7 });
    expect(result.current.prefs?.leadDays).toBe(7);
  });

  it('sendTest calls the test endpoint', async () => {
    api.sendTestPush.mockResolvedValue(1);
    const { result } = renderHook(() => usePushNotifications());
    let outcome;
    await act(async () => {
      outcome = await result.current.sendTest();
    });
    expect(api.sendTestPush).toHaveBeenCalled();
    expect(outcome).toBe('sent');
  });

  it('sendTest maps sent: 0 to none and 429 to rate-limited', async () => {
    const { result } = renderHook(() => usePushNotifications());
    api.sendTestPush.mockResolvedValueOnce(0);
    await act(async () => {
      expect(await result.current.sendTest()).toBe('none');
    });
    const err = Object.assign(new Error('429'), { isAxiosError: true, response: { status: 429 } });
    api.sendTestPush.mockRejectedValueOnce(err);
    await act(async () => {
      expect(await result.current.sendTest()).toBe('rate-limited');
    });
  });
});
