import { isPlayAppLaunch, isPlayApp, detectPlayApp } from '../play-app';
import { parseFingerprints, PLAY_APP_PACKAGE } from '../play-app-config';

const FP = Array.from({ length: 32 }, () => 'AB').join(':');

describe('isPlayAppLaunch', () => {
  it('detects the TWA start URL', () => {
    expect(isPlayAppLaunch('?source=twa', '')).toBe(true);
  });
  it('detects the android-app referrer of our package only', () => {
    expect(isPlayAppLaunch('', `android-app://${PLAY_APP_PACKAGE}/`)).toBe(true);
    expect(isPlayAppLaunch('', 'android-app://com.other.app/')).toBe(false);
  });
  it('ignores the installed PWA and plain browser visits', () => {
    expect(isPlayAppLaunch('?source=pwa', 'https://google.com/')).toBe(false);
    expect(isPlayAppLaunch('', '')).toBe(false);
  });
});

describe('detectPlayApp / isPlayApp', () => {
  beforeEach(() => {
    sessionStorage.clear();
    window.history.replaceState({}, '', '/chat');
  });

  it('remembers a TWA launch for the session after navigating away', () => {
    window.history.replaceState({}, '', '/chat?source=twa');
    detectPlayApp();
    window.history.replaceState({}, '', '/pricing');
    expect(isPlayApp()).toBe(true);
  });

  it('is false in a regular browser session', () => {
    detectPlayApp();
    expect(isPlayApp()).toBe(false);
  });
});

describe('parseFingerprints', () => {
  it('keeps valid SHA-256 fingerprints, upper-cased and trimmed', () => {
    expect(parseFingerprints(` ${FP.toLowerCase()} , ${FP}`)).toEqual([FP, FP]);
  });
  it('drops malformed values and handles unset env', () => {
    expect(parseFingerprints('AB:CD, nonsense')).toEqual([]);
    expect(parseFingerprints(undefined)).toEqual([]);
  });
});
