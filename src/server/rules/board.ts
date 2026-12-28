import type { SignalName } from './world.ts';

export type Problem = {
  kind: string;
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
  /** Everything that still exists. A problem of something else is not solved, but gone. */
  known: Set<string>;
};
