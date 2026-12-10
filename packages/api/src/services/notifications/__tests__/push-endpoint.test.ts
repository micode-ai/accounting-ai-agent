import { isAllowedPushEndpoint } from '../push-endpoint';

describe('isAllowedPushEndpoint', () => {
  test.each([
    'https://fcm.googleapis.com/fcm/send/abc:def',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAAA',
    'https://web.push.apple.com/QGuQyavXutnMH',
    'https://api.push.apple.com/3/device/abc',
    'https://wns2-par02p.notify.windows.com/w/?token=BQYAAA',
    'https://FCM.googleapis.com/fcm/send/x',
    'https://fcm.googleapis.com:443/fcm/send/x',
  ])('allows %s', (url) => {
    expect(isAllowedPushEndpoint(url)).toBe(true);
  });

  test.each([
    ['plain http', 'http://fcm.googleapis.com/fcm/send/x'],
    ['lookalike suffix', 'https://fcm.googleapis.com.evil.com/x'],
    ['lookalike prefix', 'https://evilfcm.googleapis.com/x'],
    ['bare apex of a suffix rule', 'https://push.apple.com/x'],
    ['lookalike suffix (mozilla)', 'https://push.services.mozilla.com.evil.com/x'],
    ['hyphen lookalike', 'https://evil-notify.windows.com/x'],
    ['IPv4 literal', 'https://127.0.0.1/x'],
    ['IPv4 metadata', 'https://169.254.169.254/latest/meta-data'],
    ['IPv6 literal', 'https://[::1]/x'],
    ['localhost', 'https://localhost/x'],
    ['credentials', 'https://user:pw@fcm.googleapis.com/x'],
    ['non-default port', 'https://fcm.googleapis.com:8443/x'],
    ['trailing-dot host', 'https://fcm.googleapis.com./x'],
    ['arbitrary host', 'https://push.example.com/abc'],
    ['not a url', 'fcm.googleapis.com/x'],
    ['scheme-relative, no slashes', 'https:fcm.googleapis.com/x'],
    ['scheme-relative, one slash', 'https:/fcm.googleapis.com/x'],
    ['backslash authority', 'https:\\\\fcm.googleapis.com/x'],
  ])('rejects %s', (_name, url) => {
    expect(isAllowedPushEndpoint(url)).toBe(false);
  });
});
