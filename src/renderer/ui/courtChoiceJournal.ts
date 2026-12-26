/** A small, UI-only record owned by the active UIScene. Never serialized. */
export class CourtChoiceJournal {
  private readonly entries: Array<{ day: number; title: string; choice: string }> = [];
  private readonly listeners = new Set<() => void>();

  record(day: number, title: string, choice: string): void {
    this.entries.unshift({ day, title: shortLabel(title, 24), choice: shortLabel(choice, 42) });
    if (this.entries.length > 4) this.entries.pop();
    this.notify();
  }

  clear(): void {
    if (this.entries.length === 0) return;
    this.entries.length = 0;
    this.notify();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  format(): string {
    const intro = '只记本局最近四次已结算的朝议抉择，换档后清空。';
    if (this.entries.length === 0) return intro + '\n\n尚无已结算的朝议抉择。';
    return intro + '\n\n' + this.entries.map(({ day, title, choice }) =>
      `第 ${day} 日 · ${title}\n结算选项：${choice}`,
    ).join('\n\n');
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

function shortLabel(raw: string, limit: number): string {
  const chars = Array.from(raw.replace(/\s+/g, ' ').trim());
  if (chars.length <= limit) return chars.join('');
  return chars.slice(0, limit - 1).join('') + '…';
}
