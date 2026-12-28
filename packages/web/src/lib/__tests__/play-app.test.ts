import {
  isPlayAppLaunch,
  isPlayApp,
  detectPlayApp,
  isPlayAltBillingLaunch,
  isPlayAltBillingCapable,
  buildPlayAltBillingIntentUrl,
} from '../play-app';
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

describe('isPlayAltBillingLaunch', () => {
  it('needs both the TWA launch and the alt1 capability', () => {
    expect(isPlayAltBillingLaunch('?source=twa&billing=alt1', '')).toBe(true);
    expect(isPlayAltBillingLaunch('?billing=alt1', `android-app://${PLAY_APP_PACKAGE}/`)).toBe(true);
  });
  it('rejects older app builds, unknown capabilities and plain browsers', () => {
    expect(isPlayAltBillingLaunch('?source=twa', '')).toBe(false);
    expect(isPlayAltBillingLaunch('?source=twa&billing=alt2', '')).toBe(false);
    expect(isPlayAltBillingLaunch('?billing=alt1', '')).toBe(false);
  });
});

describe('isPlayAltBillingCapable', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    window.history.replaceState({}, '', '/chat');
  });

  it('remembers the capability for the session in sessionStorage only', () => {
    window.history.replaceState({}, '', '/chat?source=twa&billing=alt1');
    detectPlayApp();
    window.history.replaceState({}, '', '/pricing');
    expect(isPlayAltBillingCapable()).toBe(true);
    expect(sessionStorage.getItem('eka:play-billing')).toBe('alt1');
    expect(localStorage.length).toBe(0);
  });

  it('is false for a Play app build without the bridge', () => {
    window.history.replaceState({}, '', '/chat?source=twa');
    detectPlayApp();
    expect(isPlayApp()).toBe(true);
    expect(isPlayAltBillingCapable()).toBe(false);
  });

  it('is false outside the Play app even with a leftover capability flag', () => {
    sessionStorage.setItem('eka:play-billing', 'alt1');
    expect(isPlayAltBillingCapable()).toBe(false);
  });

  it('detects the capability on the launch page before the detector ran', () => {
    window.history.replaceState({}, '', '/chat?source=twa&billing=alt1');
    expect(isPlayAltBillingCapable()).toBe(true);
  });
});

describe('buildPlayAltBillingIntentUrl', () => {
  it('builds the intent URL for our package', () => {
    expect(buildPlayAltBillingIntentUrl('abc123')).toBe(
      `intent://alt-billing?nonce=abc123#Intent;scheme=eksiegowyai;package=${PLAY_APP_PACKAGE};end`
    );
  });
  it('URL-encodes the nonce so it cannot break out of the query', () => {
    expect(buildPlayAltBillingIntentUrl('a+b/c=#;end&x')).toBe(
      'intent://alt-billing?nonce=a%2Bb%2Fc%3D%23%3Bend%26x#Intent;scheme=eksiegowyai;package=pl.eksiegowyai.twa;end'
    );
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
