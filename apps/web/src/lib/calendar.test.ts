import { describe, expect, it } from 'vitest';
import type { RecordRow } from '@/lib/types';
import { dayKey, itemsOf, layoutDay, monthGrid, stepDay, weekDays } from './calendar';

const r = (o: object) => o as unknown as RecordRow;

describe('calendar', () => {
  it('builds Monday-first month and week grids on IST days', () => {
    const grid = monthGrid('2027-01-15');
    expect(grid).toHaveLength(42);
    expect(grid[0]).toBe('2026-12-28');
    expect(weekDays('2027-01-14')).toEqual(['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14', '2027-01-15', '2027-01-16', '2027-01-17']);
    // 20:00 UTC is 01:30 IST the next day.
    expect(dayKey(new Date('2027-01-10T20:00:00Z'))).toBe('2027-01-11');
    expect(stepDay('2027-01-31', 'Monthly', 1)).toBe('2027-02-28');
  });

  it('projects a repeating meeting until its end date, and not one that already repeated', () => {
    const m = r({ id: 'm1', title: 'Sync', status: 'Planned', startsAt: '2027-01-04T04:30:00.000Z', endsAt: '2027-01-04T05:00:00.000Z', repeat: 'Weekly', repeatUntil: '2027-01-20', repeatedAt: null });
    const items = itemsOf('MEETING', m, '2027-01-01', '2027-01-31', '2027-01-01');
    expect(items.map((i) => [i.day, i.projected])).toEqual([['2027-01-04', false], ['2027-01-11', true], ['2027-01-18', true]]);
    expect(items[1]!.start!.toISOString()).toBe('2027-01-11T04:30:00.000Z');
    expect(items[1]!.end!.toISOString()).toBe('2027-01-11T05:00:00.000Z');
    expect(itemsOf('MEETING', r({ ...m, repeatedAt: '2027-01-04T04:30:00Z' }), '2027-01-01', '2027-01-31', '2027-01-01')).toHaveLength(1);
  });

  it('marks overdue tasks and places overlapping items side by side', () => {
    const [t] = itemsOf('TASK', r({ id: 't1', subject: 'File GST', status: 'Not Started', dueDate: '2027-01-02', repeat: 'Never' }), '2027-01-01', '2027-01-31', '2027-01-05');
    expect(t).toMatchObject({ day: '2027-01-02', overdue: true, start: null });
    const at = (id: string, s: string, e: string) => itemsOf('CALL', r({ id, subject: id, status: 'Scheduled', startsAt: s, durationMinutes: (Date.parse(e) - Date.parse(s)) / 60000 }), '2027-01-01', '2027-01-31', '2027-01-01')[0]!;
    const a = at('a', '2027-01-05T04:30:00Z', '2027-01-05T05:30:00Z');
    const b = at('b', '2027-01-05T05:00:00Z', '2027-01-05T05:30:00Z');
    const c = at('c', '2027-01-05T08:00:00Z', '2027-01-05T08:30:00Z');
    const l = layoutDay([a, b, c]);
    expect(l.get(a.key)).toEqual({ lane: 0, lanes: 2 });
    expect(l.get(b.key)).toEqual({ lane: 1, lanes: 2 });
    expect(l.get(c.key)).toEqual({ lane: 0, lanes: 1 });
  });
});
