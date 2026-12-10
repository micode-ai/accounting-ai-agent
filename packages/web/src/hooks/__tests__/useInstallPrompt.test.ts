import { renderHook, act } from '@testing-library/react';
import { useInstallPrompt, __resetInstallPromptForTests } from '../useInstallPrompt';

const IPHONE_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0 Mobile/15E148 Safari/604.1';

function setUserAgent(ua: string) {
  Object.defineProperty(window.navigator, 'userAgent', { value: ua, configurable: true });
}

function mockMatchMedia(standalone: boolean) {
  window.matchMedia = jest.fn().mockImplementation((query: string) => ({
    matches: standalone && query === '(display-mode: standalone)',
    media: query,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  })) as unknown as typeof window.matchMedia;
}

function fireInstallPrompt(outcome: 'accepted' | 'dismissed', reject = false) {
  const event = new Event('beforeinstallprompt') as Event & {
    prompt: jest.Mock;
    userChoice: Promise<{ outcome: string }>;
  };
  event.prompt = reject ? jest.fn().mockRejectedValue(new Error('boom')) : jest.fn().mockResolvedValue(undefined);
  event.userChoice = Promise.resolve({ outcome });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

describe('useInstallPrompt', () => {
  const originalUa = window.navigator.userAgent;

  beforeEach(() => {
    __resetInstallPromptForTests();
    mockMatchMedia(false);
    setUserAgent(originalUa);
    delete (window.navigator as { standalone?: boolean }).standalone;
  });

  afterAll(() => setUserAgent(originalUa));

  it('captures beforeinstallprompt and exposes canPrompt', () => {
    const { result } = renderHook(() => useInstallPrompt());
    expect(result.current.canPrompt).toBe(false);
    fireInstallPrompt('accepted');
    expect(result.current.canPrompt).toBe(true);
  });

  it('promptInstall calls the deferred prompt and returns its outcome', async () => {
    const { result } = renderHook(() => useInstallPrompt());
    const event = fireInstallPrompt('dismissed');
    let outcome: string | undefined;
    await act(async () => {
      outcome = await result.current.promptInstall();
    });
    expect(event.prompt).toHaveBeenCalled();
    expect(outcome).toBe('dismissed');
    expect(result.current.canPrompt).toBe(false);
  });

  it('promptInstall returns unavailable when no prompt was captured', async () => {
    const { result } = renderHook(() => useInstallPrompt());
    let outcome: string | undefined;
    await act(async () => {
      outcome = await result.current.promptInstall();
    });
    expect(outcome).toBe('unavailable');
  });

  it('isStandalone true when display-mode standalone matches', () => {
    mockMatchMedia(true);
    const { result } = renderHook(() => useInstallPrompt());
    expect(result.current.isStandalone).toBe(true);
  });

  it('isStandalone true when navigator.standalone is set', () => {
    Object.defineProperty(window.navigator, 'standalone', { value: true, configurable: true });
    const { result } = renderHook(() => useInstallPrompt());
    expect(result.current.isStandalone).toBe(true);
  });

  it('isStandalone false in a regular browser tab', () => {
    const { result } = renderHook(() => useInstallPrompt());
    expect(result.current.isStandalone).toBe(false);
  });

  it('isIosSafari true for iPhone Safari UA, false for CriOS', () => {
    setUserAgent(IPHONE_SAFARI);
    expect(renderHook(() => useInstallPrompt()).result.current.isIosSafari).toBe(true);
    setUserAgent(IPHONE_CHROME);
    expect(renderHook(() => useInstallPrompt()).result.current.isIosSafari).toBe(false);
  });

  it('event fired before hook mount is still available (canPrompt true) to a hook mounted later', () => {
    fireInstallPrompt('accepted');
    const { result } = renderHook(() => useInstallPrompt());
    expect(result.current.canPrompt).toBe(true);
  });

  it('second hook instance sees the same deferred prompt', async () => {
    const first = renderHook(() => useInstallPrompt());
    const event = fireInstallPrompt('accepted');
    const second = renderHook(() => useInstallPrompt());
    expect(second.result.current.canPrompt).toBe(true);
    await act(async () => {
      await second.result.current.promptInstall();
    });
    expect(event.prompt).toHaveBeenCalledTimes(1);
    expect(first.result.current.canPrompt).toBe(false);
  });

  it('promptInstall resolves unavailable when prompt() throws', async () => {
    const { result } = renderHook(() => useInstallPrompt());
    fireInstallPrompt('accepted', true);
    let outcome: string | undefined;
    await act(async () => {
      outcome = await result.current.promptInstall();
    });
    expect(outcome).toBe('unavailable');
  });

  it('appinstalled clears canPrompt and marks standalone', () => {
    const { result } = renderHook(() => useInstallPrompt());
    fireInstallPrompt('accepted');
    expect(result.current.canPrompt).toBe(true);
    act(() => {
      window.dispatchEvent(new Event('appinstalled'));
    });
    expect(result.current.canPrompt).toBe(false);
    expect(result.current.isStandalone).toBe(true);
  });
});
