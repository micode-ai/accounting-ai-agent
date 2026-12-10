/**
 * Allow-list of browser push-service hosts. A subscription endpoint is a URL the API later
 * POSTs to, so accepting arbitrary hosts would be a (blind) SSRF primitive.
 */

import { parse as legacyParse } from 'url';

const EXACT_HOSTS = new Set(['fcm.googleapis.com', 'web.push.apple.com']);
const HOST_SUFFIXES = ['.push.services.mozilla.com', '.push.apple.com', '.notify.windows.com'];

export function isAllowedPushEndpoint(endpoint: string): boolean {
  // web-push sends with the legacy url.parse(); forms such as `https:host/x` or `https:/host/x`
  // pass WHATWG URL but parse there with a null hostname (request goes to localhost).
  if (!endpoint.startsWith('https://')) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  if (url.port !== '' && url.port !== '443') return false;
  const host = url.hostname.toLowerCase();
  if (legacyParse(endpoint).hostname?.toLowerCase() !== host) return false;
  return EXACT_HOSTS.has(host) || HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}
