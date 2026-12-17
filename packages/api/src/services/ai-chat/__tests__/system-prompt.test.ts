import { getSystemPrompt } from '../constants';

describe('getSystemPrompt', () => {
  it("carries today's Warsaw date so relative periods resolve", () => {
    // 23:30 UTC on 31 Dec is already 1 Jan in Warsaw
    const prompt = getSystemPrompt('pl', undefined, undefined, new Date('2026-12-31T23:30:00Z'));
    expect(prompt).toContain('Today is 2027-01-01 (Europe/Warsaw)');
  });

  it('keeps the date after the stable part and before the memory context', () => {
    const prompt = getSystemPrompt('en', '## Memory\n- fact', undefined, new Date('2026-12-17T10:00:00Z'));
    const date = prompt.indexOf('## Current Date');
    expect(date).toBeGreaterThan(prompt.indexOf('## Data Accuracy Guidelines'));
    expect(date).toBeLessThan(prompt.indexOf('## Memory'));
  });
});
