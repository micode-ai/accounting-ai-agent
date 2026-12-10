import { unsubscribeCurrentDevice, unsubscribeCurrentDeviceOnLogout } from './push-device';
import * as pushApi from '@/lib/api/push';

jest.mock('@/lib/api/push', () => ({ unsubscribePush: jest.fn() }));
const api = pushApi as jest.Mocked<typeof pushApi>;

let subscription: { endpoint: string; unsubscribe: jest.Mock } | null;

function mockServiceWorker(getRegistration: jest.Mock) {
  Object.defineProperty(navigator, 'serviceWorker', { value: { getRegistration }, configurable: true });
}

beforeEach(() => {
  jest.clearAllMocks();
  subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/x', unsubscribe: jest.fn().mockResolvedValue(true) };
  mockServiceWorker(jest.fn().mockResolvedValue({ pushManager: { getSubscription: jest.fn(async () => subscription) } }));
  api.unsubscribePush.mockResolvedValue(undefined);
});

describe('unsubscribeCurrentDevice', () => {
  it('unsubscribes locally and DELETEs the endpoint on the server', async () => {
    const sub = subscription!;
    await expect(unsubscribeCurrentDevice()).resolves.toBe(true);
    expect(sub.unsubscribe).toHaveBeenCalled();
    expect(api.unsubscribePush).toHaveBeenCalledWith('https://fcm.googleapis.com/fcm/send/x');
  });

  it('is a no-op without a subscription', async () => {
    subscription = null;
    await expect(unsubscribeCurrentDevice()).resolves.toBe(false);
    expect(api.unsubscribePush).not.toHaveBeenCalled();
  });
});

describe('unsubscribeCurrentDeviceOnLogout', () => {
  it('removes the subscription', async () => {
    const sub = subscription!;
    await unsubscribeCurrentDeviceOnLogout();
    expect(sub.unsubscribe).toHaveBeenCalled();
    expect(api.unsubscribePush).toHaveBeenCalled();
  });

  it('never throws (local unsubscribe failure)', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    subscription!.unsubscribe.mockRejectedValue(new Error('boom'));
    await expect(unsubscribeCurrentDeviceOnLogout()).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it('never throws when the server DELETE fails', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    api.unsubscribePush.mockRejectedValue(new Error('401'));
    await expect(unsubscribeCurrentDeviceOnLogout()).resolves.toBeUndefined();
    spy.mockRestore();
  });

  it('gives up after the timeout so logout is never blocked', async () => {
    jest.useFakeTimers();
    try {
      mockServiceWorker(jest.fn(() => new Promise(() => {})));
      const done = jest.fn();
      const p = unsubscribeCurrentDeviceOnLogout(3000).then(done);
      await jest.advanceTimersByTimeAsync(2999);
      expect(done).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      await p;
      expect(done).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('does nothing when service workers are unavailable', async () => {
    Object.defineProperty(navigator, 'serviceWorker', { value: undefined, configurable: true });
    await expect(unsubscribeCurrentDeviceOnLogout()).resolves.toBeUndefined();
    expect(api.unsubscribePush).not.toHaveBeenCalled();
  });
});
