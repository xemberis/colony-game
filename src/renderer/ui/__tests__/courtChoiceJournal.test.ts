import { describe, expect, it } from 'vitest';
import { CourtChoiceJournal } from '../courtChoiceJournal';

describe('CourtChoiceJournal', () => {
  it('keeps only the latest four, newest-first even for repeated events on the same day', () => {
    const journal = new CourtChoiceJournal();
    for (let i = 1; i <= 5; i++) journal.record(2, '同一事件', `选项${i}`);
    const body = journal.format();
    expect(body.match(/第 2 日/g)).toHaveLength(4);
    expect(body).not.toContain('选项1');
    expect(body.indexOf('选项5')).toBeLessThan(body.indexOf('选项4'));
  });

  it('bounds long visible labels and collapses line breaks', () => {
    const journal = new CourtChoiceJournal();
    journal.record(3, '长\n标题'.repeat(15), '决定'.repeat(35));
    const [title, choice] = journal.format().split('\n').slice(2);
    expect(title).toMatch(/^第 3 日 · 长 标题.*…$/);
    expect(Array.from(title!.split(' · ')[1]!).length).toBe(24);
    expect(Array.from(choice!.split('：')[1]!).length).toBe(42);
  });
});
