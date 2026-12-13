import { helpTopics } from '../schema';

describe('help topics', () => {
  it('loads every topic in pl, en and ru', () => {
    expect(helpTopics.length).toBe(22);
    for (const t of helpTopics) {
      expect(t.titlePl && t.titleEn && t.titleRu).toBeTruthy();
      expect(t.contentPl && t.contentEn && t.contentRu).toBeTruthy();
    }
  });

  it('has the wFirma HR import topic in the wfirma category', () => {
    const topic = helpTopics.find((t) => t.slug === 'hr-wfirma-import');
    expect(topic).toMatchObject({ category: 'wfirma' });
    expect(topic?.contentPl).toContain('ZUS Pracownika');
  });

  it('slugs are unique', () => {
    expect(new Set(helpTopics.map((t) => t.slug)).size).toBe(helpTopics.length);
  });
});
