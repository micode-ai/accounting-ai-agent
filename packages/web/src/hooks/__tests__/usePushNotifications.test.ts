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

  it('status is unsupported when there is no service worker registration', async () => {
    setup({ registration: false });
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(api.getVapidPublicKey).not.toHaveBeenCalled());
    expect(result.current.status).toBe('unsupported');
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
    await act(async () => {
      await result.current.sendTest();
    });
    expect(api.sendTestPush).toHaveBeenCalled();
  });
});
