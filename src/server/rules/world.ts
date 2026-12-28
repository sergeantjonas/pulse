import type { awaited, databases, gaps, problems, self, signals } from '../db/schema.ts';
import type { Lists } from '../lists.ts';

export type Signal = typeof signals.$inferSelect;
export type Gap = typeof gaps.$inferSelect;
export type OpenProblem = typeof problems.$inferSelect;

/** Everything that a round looks at. The rules read nothing else, also not the clock. */
export type World = {
  now: Date;
  lists: Lists;
  self: typeof self.$inferSelect;
  signals: Signal[];
  awaited: (typeof awaited.$inferSelect)[];
  databases: (typeof databases.$inferSelect)[];
  /** Those that can still excuse something. */
  gaps: Gap[];
  open: OpenProblem[];
};

/** What tells one signal from another. The subject is null while nothing was heard. */
export type SignalName = { source: string; type: string; subject: string | null };

// The subject comes last, because only that can hold a space.
export const keyOf = ({ source, type, subject }: SignalName): string =>
  `${source} ${type} ${subject ?? ''}`;
