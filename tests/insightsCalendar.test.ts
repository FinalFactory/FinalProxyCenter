import { describe, expect, test } from 'bun:test';
import {
  HOUR_MS,
  hourFloor,
  localParts,
  localWeekdayHour,
  nextDayStart,
  startOfDate,
  startOfDay,
} from '../src/features/insights/model/calendar';
import { windowFamily } from '../src/features/insights/model/limitWindow';

describe('insights calendar', () => {
  test('fixed offsets start days at local midnight', () => {
    expect(startOfDate(2026, 10, 13, 'Etc/GMT-2')).toBe(Date.parse('2026-10-12T22:00:00Z'));
    expect(startOfDate(2026, 10, 13, 'Asia/Kolkata')).toBe(Date.parse('2026-10-12T18:30:00Z'));
  });

  test('daylight saving days have 23 and 25 hours', () => {
    const spring = startOfDate(2026, 3, 29, 'Europe/Berlin');
    const autumn = startOfDate(2026, 10, 25, 'Europe/Berlin');
    expect((nextDayStart(spring, 'Europe/Berlin') - spring) / HOUR_MS).toBe(23);
    expect((nextDayStart(autumn, 'Europe/Berlin') - autumn) / HOUR_MS).toBe(25);
  });

  test('a missing midnight starts the day at its first valid local minute', () => {
    const start = startOfDate(2026, 9, 6, 'America/Santiago');
    const parts = localParts(start, 'America/Santiago');
    expect([parts.day, parts.hour, parts.minute]).toEqual([6, 1, 0]);
    expect(startOfDay(start + 5 * HOUR_MS, 'America/Santiago')).toBe(start);
  });

  test('overflowing dates normalise and hours floor in UTC', () => {
    expect(startOfDate(2026, 1, 32, 'UTC')).toBe(Date.parse('2026-02-01T00:00:00Z'));
    expect(hourFloor(Date.parse('2026-10-13T05:59:59.999Z'))).toBe(Date.parse('2026-10-13T05:00:00Z'));
  });

  test('weekdays are Monday based', () => {
    // 2026-10-17 is a Saturday.
    expect(localWeekdayHour(Date.parse('2026-10-17T12:00:00Z'), 'UTC')).toEqual({ weekday: 5, hour: 12 });
  });

  test('window families come from labels, then known Claude families', () => {
    expect(windowFamily({ id: 'week', label: 'Week (Opus)' })).toBe('opus');
    expect(windowFamily({ id: 'week', label: 'Week · all models' })).toBeNull();
    expect(windowFamily({ id: 'seven-day-sonnet', label: 'Weekly' })).toBe('sonnet');
    expect(windowFamily({ id: 'seven-day', label: 'Weekly (7d)' })).toBeNull();
  });
});
