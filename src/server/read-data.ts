import type { Fact } from '../contract/fact.ts';

type DataOf<Type extends Fact['type']> = Extract<Fact, { type: Type }>['data'];
type Kept = { data: Record<string, unknown> };

// The route has checked these before a fact is kept, and nothing else writes them.
export const reportOf = ({ data }: Kept) => data as DataOf<'gg.vyoh.server'>;
export const backupsOf = ({ data }: Kept) => data as DataOf<'gg.vyoh.backups'>;
/** Only the check of a site writes this. It is missing when the answer was not good. */
export const answerMsOf = ({ data }: Kept) => data.answerMs as number | undefined;
export const dumpedAt = ({ data }: Kept) => new Date((data as DataOf<'gg.vyoh.restore'>).dumpedAt);
