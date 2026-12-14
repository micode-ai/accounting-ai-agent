import { saveBlob } from '../download';

describe('saveBlob', () => {
  it('keeps the object URL alive long enough for the browser to start the download', () => {
    jest.useFakeTimers();
    const revoke = jest.fn();
    Object.assign(URL, { createObjectURL: jest.fn(() => 'blob:x'), revokeObjectURL: revoke });
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    saveBlob(new Blob(['%PDF']), 'paski-2026-11.pdf');
    expect(click).toHaveBeenCalled();
    jest.advanceTimersByTime(1000);
    expect(revoke).not.toHaveBeenCalled();
    jest.advanceTimersByTime(10_000);
    expect(revoke).toHaveBeenCalledWith('blob:x');
    jest.useRealTimers();
  });
});
