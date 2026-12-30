import { vi } from 'vitest';
import type { Fact } from '../src/contract/fact.ts';
import { openChannel } from '../src/server/messages/discord.ts';
import { MESSAGES, type ProblemRow, type Row, type Table } from '../src/server/messages/table.ts';
import { makeTeller } from '../src/server/messages/tell.ts';
import { DAY } from '../src/server/rules/time.ts';
import { OWNER, startDiscord } from './discord.ts';
import { makeSimulation } from './simulation.ts';

/** How long pulse waits here for an answer of Discord. */
const PATIENCE = 200;

/** The simulation, with a stand-in for Discord that hears of every round. */
export async function makeTelling() {
  const world = makeSimulation();
  const { fact, send, db, lists, now, inFuture } = world;
  const discord = await startDiscord();
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const channel = openChannel({ address: discord.address, owner: OWNER }, PATIENCE);
  const startTeller = (to = channel) => makeTeller(db as never, lists, to, log as never);
  let tell = startTeller();

  return {
    ...world,
    // A copy would be that of before the first reset.
    get out() {
      return world.out;
    },
    discord,
    channel,
    log,
    startTeller,
    tell: () => tell(now()),
    /** Pulse starts again, and remembers only what its database has. */
    restart: () => {
      tell = startTeller();
    },
    /** From now on a round tells nobody. */
    stopTelling: () => world.afterRound(async () => {}),
    setRows: (rows: Partial<Table> | Partial<Record<ProblemRow, Row>>) => {
      lists.messages = { ...MESSAGES, ...rows } as Table;
    },
    failed: (type: Fact['type'], subject: string, text = 'it did not start') =>
      send(fact('deployer.vyoh', type, subject, { data: { outcome: 'failed', text } })),
    good: (type: Fact['type'], subject: string) => send(fact('deployer.vyoh', type, subject)),
    /** What the state says of the message of each open problem. */
    told: async () => (await world.state()).problems.map(({ message }) => message),
    /** Everything is fine, nobody was told anything, and it is 13:00 in Brussels. */
    async reset() {
      discord.reset();
      vi.clearAllMocks();
      lists.messages = MESSAGES;
      tell = startTeller();
      world.afterRound(() => tell(now()));
      world.setNow(new Date('2027-01-10T12:00:00Z'));
      await world.reset();
      // The nights are only in the test about them.
      for (const server of ['vyoh', 'vyoh-argus']) {
        const databases = (world.out.databases[server] ?? []).map((name) => ({ name }));
        const data = { databases, nextBefore: inFuture(365 * DAY) };
        await send(fact(`backups.${server}`, 'gg.vyoh.backups', server, { data }));
      }
    },
    async close() {
      await world.close();
      await discord.close();
    },
  };
}

export const DEPLOYER = 'First: `docker logs --tail 50 platform_deployer-deployer-1` on vyoh';
