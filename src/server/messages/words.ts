import type { facts, messages, problems } from '../db/schema.ts';
import { type Lists, senderOf } from '../lists.ts';
import { certificateOf } from '../rules/certificates.ts';
import { dueOf, isClockOff, isLive } from '../rules/fact.ts';
import { between } from '../rules/time.ts';
import { keyOf, type Signal } from '../rules/world.ts';
import { fill, join, own, type Places, plain, type Shown } from './fill.ts';
import type { Ending, ProblemRow, Row, RowOfProblem, Table } from './table.ts';
import { showDuration, showTime } from './times.ts';

type Problem = typeof problems.$inferSelect;
type Fact = Pick<typeof facts.$inferSelect, 'type' | 'subject' | 'source' | 'text'>;
type Words = Pick<typeof messages.$inferSelect, 'title' | 'text'>;

/** A name can be as long as a sender wants, and the title has to stay readable. */
const LONGEST_NAME = 100;
const name = (value: string | null | undefined) => plain(value ?? '', LONGEST_NAME) || null;

/**
 * A container is called after its project and its own name there. Those of the platform say
 * the same twice: "platform_keycloak/keycloak" is "keycloak".
 */
function nameOf(type: string | undefined, subject: string | null): Shown | null {
  if (type !== 'gg.vyoh.container' || subject === null) return name(subject);
  const [project, service] = subject.replace(/^platform_/, '').split('/');
  return name(service === undefined || service === project ? project : `${project}/${service}`);
}

/** The row of the table that a message says it comes from. */
export const rowOf = (table: Table, row: string): Row =>
  (table as Partial<Record<string, Row>>)[row] ?? table.other;

/** What is known of a problem for as long as it is kept, so also once it is over. */
const lastingOf = ({ subject, server, parts: [first] }: Problem) => ({
  name: nameOf(first?.type, subject),
  server: name(server),
  sender: name(first?.source),
  type: name(first?.type),
});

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
    ...lastingOf(problem),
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
    name: nameOf(type, subject),
    server: name(senderOf(lists, source)?.server),
    sender: name(source),
    reason: text ? plain(text) : null,
  };
  return { row, ...write(rowOf(lists.messages, row), places) };
}

/** Of a row that this version does not know, the one for all others says it. */
const overOf = (table: Table, row: string): string =>
  (table as Partial<Record<string, Partial<RowOfProblem>>>)[row]?.over ?? table.other.over;

/** What a message becomes when its problem is over. Null when it stays as it is. */
export function wordsOfEnd(
  problem: Problem,
  { row: from, title }: Pick<typeof messages.$inferSelect, 'row' | 'title'>,
  whole: string | null,
  table: Table,
): Words | null {
  const { ending, openedAt, closedAt } = problem;
  // An ending of a later version, after going back to this one, is one too.
  const row = table[ending ?? 'solved'] ?? table.solved;
  if (row.send === 'no' || !closedAt) return null;
  const places = {
    duration: own(showDuration(between(openedAt, closedAt))),
    title: own(title),
    over: fill(overOf(table, from), lastingOf(problem)),
    whole: whole === null ? null : own(whole),
  };
  // The title stays, for a problem that comes back and for the reminder.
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
