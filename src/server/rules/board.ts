import type { SignalName } from './world.ts';

/** What pulse finds out itself. */
export type OwnKind =
  | 'server-down'
  | 'deployer-silent'
  | 'server-silent'
  | 'sites-down'
  | 'group-down'
  | 'nothing-arrives'
  | 'cut-off'
  | 'checks-late'
  | 'certificate-runs-out'
  | 'disk-fills-up'
  | 'database-without-backup'
  | 'pulse-was-away'
  | 'pulse-was-cut-off'
  | 'pulse-was-restored'
  | 'nothing-arrived';

/** "failed" and "late" are about one signal. Each kind has a row in the table of messages. */
export type Kind = 'failed' | 'late' | OwnKind;

export type Problem = {
  kind: Kind;
  /** What it is about, such as a project, a server or a group. */
  subject: string | null;
  server: string | null;
  since: Date;
  /** Every signal that this one problem explains. */
  parts: SignalName[];
  /** Whether it may open now. One that is open already does not close by waiting. */
  opens: boolean;
};

/** What a round found. */
export type Board = {
  /** What is wrong, by key. A key stays the same for as long as the cause does. */
  problems: Map<string, Problem>;
  /** Of these nothing new is known, so one that is open stays open. */
  stay: Set<string>;
  /** These are part of another problem, by its key. */
  partOf: Map<string, string>;
  /** Sites that answer. One that falls later is not explained by what explained it before. */
  answering: Set<string>;
  /** Everything that still exists. A problem of something else is not solved, but gone. */
  known: Set<string>;
};
