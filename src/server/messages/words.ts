import type { facts, messages, problems } from '../db/schema.ts';
import { type Lists, senderOf } from '../lists.ts';
import { certificateOf } from '../rules/certificates.ts';
import { dueOf, isClockOff, isLive } from '../rules/fact.ts';
import { between } from '../rules/time.ts';
import { keyOf, type Signal } from '../rules/world.ts';
import { fill, join, own, type Places, plain } from './fill.ts';
import type { Ending, ProblemRow, Row, Table } from './table.ts';
import { showDuration, showTime } from './times.ts';

type Problem = typeof problems.$inferSelect;
type Fact = Pick<typeof facts.$inferSelect, 'type' | 'subject' | 'source' | 'text'>;
type Words = Pick<typeof messages.$inferSelect, 'title' | 'text'>;

/** A name can be as long as a sender wants, and the title has to stay readable. */
const LONGEST_NAME = 100;
const name = (value: string | null | undefined) => plain(value ?? '', LONGEST_NAME) || null;

/** The row of the table that a message says it comes from. */
export const rowOf = (table: Table, row: string): Row =>
  (table as Partial<Record<string, Row>>)[row] ?? table.other;

/** Which row tells about a problem, and what it says now. */
export function wordsOf(problem: Problem, signals: Signal[], lists: Lists, now: Date) {
  const [first] = problem.parts;
  // The other kinds are about more than one signal, or about none.
  const isOne = ['failed', 'late', 'disk-fills-up'].includes(problem.kind);
  const signal = isOne && first ? signals.find((one) => keyOf(one) === keyOf(first)) : undefined;
  const certificate =
    problem.kind === 'certificate-runs-out' && first
      ? signals.find((one) => keyOf(one) === keyOf(first))
      : undefined;
  const row = rowFor(problem, signal);
  const time = (moment: Date | null | undefined) => moment && own(showTime(moment, now));
  const due = signal ? dueOf(signal) : problem.since;
  const places: Places = {
    name: name(problem.subject),
    server: name(problem.server),
    sender: name(first?.source),
    type: name(first?.type),
    reason: signal?.text ? plain(signal.text) : null,
    since: time(problem.since) ?? null,
    opened: time(problem.openedAt) ?? null,
    expected: time(due) ?? null,
    lastGood: (signal && time(signal.lastOkAt)) || null,
    expires: time(certificate && new Date(certificateOf(certificate).expires)) ?? null,
    count: own(problem.parts.length),
  };
  return {
    row,
    basis: `${row} ${basisOf(problem, signal)}`,
    ...write(rowOf(lists.messages, row), places),
  };
}

/** What the text is about. With another one it is made again. */
function basisOf({ since, parts }: Problem, signal: Signal | undefined): string {
  if (!signal) return `${since.getTime()} ${parts.length}`;
  // A report comes every minute, with numbers that differ each time.
  return isLive(signal.type) ? '' : signal.factId;
}

function rowFor({ kind, parts }: Problem, signal: Signal | undefined): ProblemRow {
  const [first] = parts;
  if ((kind !== 'failed' && kind !== 'late') || !first) return kind as ProblemRow;
  if (first.subject === null) return 'never-heard';
  if (signal && signal.outcome !== 'failed' && isClockOff(signal)) return 'clock-off';
  return `${first.type} ${kind}` as ProblemRow;
}

export function wordsOfGood({ type, subject, source, text }: Fact, lists: Lists) {
  const row = `${type} good`;
  const places = {
    name: name(subject),
    server: name(senderOf(lists, source)?.server),
    sender: name(source),
    reason: text ? plain(text) : null,
  };
  return { row, ...write(rowOf(lists.messages, row), places) };
}

/** What a message becomes when its problem is over. Null when it stays as it is. */
export function wordsOfEnd(
  { ending, openedAt, closedAt }: Problem,
  title: string,
  whole: string | null,
  table: Table,
): Words | null {
  // An ending of a later version, after going back to this one, is one too.
  const row = table[ending ?? 'solved'] ?? table.solved;
  if (row.send === 'no' || !closedAt) return null;
  const places = {
    duration: own(showDuration(between(openedAt, closedAt))),
    title: own(title),
    whole: whole === null ? null : own(whole),
  };
  // The title stays, so a problem that comes back is not "Solved after" twice.
  return { title, text: write(row, places).text };
}

/** Names all that is open, or says how many it cannot name. */
export function wordsOfReminder(
  open: { title: string; since: Date }[],
  silent: number,
  { reminder }: Table,
  now: Date,
): Words {
  const items = open.map(({ title, since }) =>
    fill(reminder.item, { title: own(title), since: own(showTime(since, now)) }),
  );
  const shown = items.slice(0, countThatFits(items));
  if (shown.length < items.length) {
    shown.push(fill(reminder.rest, { count: own(items.length - shown.length) }));
  }
  return write(reminder, {
    list: shown.length > 0 ? own(shown.join('\n')) : null,
    silent: silent > 0 ? own(silent) : null,
    count: own(open.length + silent),
  });
}

/** Far enough under what Discord takes for the other lines. */
const MOST_IN_LIST = 1_700;

function countThatFits(items: string[]): number {
  let left = MOST_IN_LIST;
  const last = items.findIndex((item) => {
    left -= item.length + 1;
    return left < 0;
  });
  return last < 0 ? items.length : last;
}

function write({ title, text = '' }: Row | Ending, places: Places): Words {
  const filled = fill(title, places);
  return { title: filled, text: join(filled, fill(text, places)) };
}
