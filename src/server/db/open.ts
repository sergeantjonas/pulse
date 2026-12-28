import type { Database } from '@vyoh/server/database';
import type * as schema from './schema.ts';

export type Db = Database<typeof schema>;
export type Transaction = Parameters<Parameters<Db['transaction']>[0]>[0];
