import { parseImageSize } from './image-size';

describe('parseImageSize', () => {
  it('reads a WxH title as the intrinsic size', () => {
    expect(parseImageSize('720x1280')).toEqual({ width: 720, height: 1280 });
    expect(parseImageSize(' 1200x630 ')).toEqual({ width: 1200, height: 630 });
  });

  it('returns null for a regular title or no title', () => {
    expect(parseImageSize('Zrzut ekranu')).toBeNull();
    expect(parseImageSize('720 x 1280')).toBeNull();
    expect(parseImageSize('')).toBeNull();
    expect(parseImageSize(undefined)).toBeNull();
    expect(parseImageSize(null)).toBeNull();
  });

  it('rejects zero dimensions', () => {
    expect(parseImageSize('0x100')).toBeNull();
    expect(parseImageSize('100x0')).toBeNull();
  });
});
