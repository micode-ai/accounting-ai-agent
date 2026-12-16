import fs from 'fs';
import path from 'path';
import {
  GOOGLE_PLAY_BADGE_SIZE,
  PLAY_STORE_URL,
  googlePlayBadgeSrc,
  googlePlayBadgeWidth,
  isAndroidUserAgent,
} from '../app-links';
import { PLAY_APP_PACKAGE } from '../play-app-config';
import { MICODE_LINKS } from '../external-links';

const PUBLIC_DIR = path.join(__dirname, '..', '..', '..', 'public');

/** Width and height from a PNG's IHDR chunk. */
function pngSize(file: string): { width: number; height: number } {
  const buf = fs.readFileSync(file);
  expect(buf.subarray(1, 4).toString('ascii')).toBe('PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

describe('PLAY_STORE_URL', () => {
  it('points at the Google Play listing of our package', () => {
    expect(PLAY_STORE_URL).toBe(
      'https://play.google.com/store/apps/details?id=pl.eksiegowyai.twa',
    );
    expect(new URL(PLAY_STORE_URL).searchParams.get('id')).toBe(PLAY_APP_PACKAGE);
  });

  it('is not listed among the other MICODE products', () => {
    expect(MICODE_LINKS.map((l) => l.url)).not.toContain(PLAY_STORE_URL);
  });
});

describe('googlePlayBadgeSrc', () => {
  it.each(['pl', 'en', 'ru'] as const)('serves the official %s badge from public/', (locale) => {
    const src = googlePlayBadgeSrc(locale);
    expect(src).toBe(`/badges/google-play/${locale}.png`);
    const file = path.join(PUBLIC_DIR, src);
    expect(fs.existsSync(file)).toBe(true);
    expect(pngSize(file)).toEqual(GOOGLE_PLAY_BADGE_SIZE);
  });
});

describe('googlePlayBadgeWidth', () => {
  it("keeps Google's aspect ratio", () => {
    expect(googlePlayBadgeWidth(250)).toBe(646);
    expect(googlePlayBadgeWidth(60)).toBe(155);
    expect(googlePlayBadgeWidth(48)).toBe(124);
  });
});

describe('isAndroidUserAgent', () => {
  it('detects Android phones and tablets', () => {
    expect(
      isAndroidUserAgent(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
      ),
    ).toBe(true);
    expect(isAndroidUserAgent('Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36')).toBe(true);
  });

  it('ignores iOS and desktop browsers', () => {
    expect(
      isAndroidUserAgent(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
      ),
    ).toBe(false);
    expect(
      isAndroidUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36'),
    ).toBe(false);
  });
});
