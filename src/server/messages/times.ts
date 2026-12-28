import { DAY, HOUR, MINUTE } from '../rules/time.ts';
import type { Hours } from './table.ts';

const format = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Brussels',
  hourCycle: 'h23',
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function inBrussels(moment: Date) {
  const parts = new Map(format.formatToParts(moment).map(({ type, value }) => [type, value]));
  const day = `${parts.get('day')} ${parts.get('month')}`;
  return {
    day,
    date: `${day} ${parts.get('year')}`,
    hour: Number(parts.get('hour')),
    clock: `${parts.get('hour')}:${parts.get('minute')}`,
  };
}

/** Such as "06:30", and "26 Dec 06:30" for another day. */
export function showTime(moment: Date, now: Date): string {
  const { day, date, clock } = inBrussels(moment);
  return date === inBrussels(now).date ? clock : `${day} ${clock}`;
}

/** Such as "28 Dec 2026", to tell one day from another. */
export const dayOf = (moment: Date): string => inBrussels(moment).date;

export function isWithin(hours: Hours | undefined, now: Date): boolean {
  if (!hours) return true;
  const { hour } = inBrussels(now);
  return hour >= hours.from && hour < hours.until;
}

/** Such as "2 h 10 min". Never "0 min". */
export function showDuration(ms: number): string {
  const units: [number, string][] = [
    [DAY, 'd'],
    [HOUR, 'h'],
    [MINUTE, 'min'],
  ];
  let left = Math.max(ms, MINUTE);
  const parts = units.map(([size, name]) => {
    const count = Math.floor(left / size);
    left -= count * size;
    return count > 0 ? `${count} ${name}` : '';
  });
  // Minutes say nothing any more after a day.
  return parts
    .slice(0, parts[0] ? 2 : 3)
    .filter(Boolean)
    .join(' ');
}
