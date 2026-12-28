import { renderHook } from '@testing-library/react';
import { useAndroidPlayStoreOffer } from '../useAndroidPlayStoreOffer';

const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';

function setUserAgent(ua: string) {
  Object.defineProperty(window.navigator, 'userAgent', { value: ua, configurable: true });
}

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState({}, '', '/chat');
});

describe('useAndroidPlayStoreOffer', () => {
  it('offers the Play app in an Android browser', () => {
    setUserAgent(ANDROID_UA);
    const { result } = renderHook(() => useAndroidPlayStoreOffer());
    expect(result.current).toBe(true);
  });

  it('does not offer it on desktop', () => {
    setUserAgent(DESKTOP_UA);
    const { result } = renderHook(() => useAndroidPlayStoreOffer());
    expect(result.current).toBe(false);
  });

  it('does not offer it inside the Play app', () => {
    setUserAgent(ANDROID_UA);
    window.history.replaceState({}, '', '/chat?source=twa');
    const { result } = renderHook(() => useAndroidPlayStoreOffer());
    expect(result.current).toBe(false);
  });
});
