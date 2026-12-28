import type { Fact } from '../contract/fact.ts';

type DataOf<Type extends Fact['type']> = Extract<Fact, { type: Type }>['data'];
type Kept = { data: Record<string, unknown> };

// The route has checked these before a fact is kept, and nothing else writes them.
export const reportOf = ({ data }: Kept) => data as DataOf<'gg.vyoh.server'>;
export const backupsOf = ({ data }: Kept) => data as DataOf<'gg.vyoh.backups'>;
export const dumpedAt = ({ data }: Kept) => new Date((data as DataOf<'gg.vyoh.restore'>).dumpedAt);
