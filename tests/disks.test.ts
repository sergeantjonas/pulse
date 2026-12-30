import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { facts } from '../src/server/db/schema.ts';
import { DAYS_BACK, judgeDisk } from '../src/server/rules/disks.ts';
import { DISK } from '../src/server/rules/fact.ts';
import { GB } from '../src/server/rules/limits.ts';
import { DAY, dayNumberOf, HOUR, MINUTE } from '../src/server/rules/time.ts';
import { makeTelling } from './telling.ts';

const world = await makeTelling();
afterAll(world.close);

/** In GB. */
const argus = { size: 74.8, limit: 54.8, from: 11.4 };
const vyoh = { size: 250, limit: 250, from: 76 };

describe('the rule for a disk, on made-up days', () => {
  type Grow = (day: number, random: () => number, used: number) => number;
  type Case = {
    disk: typeof argus;
    grows: Grow;
    /** Each day with this number is missing. */
    missing?: number;
    /** How many messages there are at least and at most. */
    messages: [number, number];
    /** With at least this much room at the first one, in whole GB. */
    room?: number;
    /** The days on which it can be solved. */
    solved?: [number, number];
  };
  const from60 =
    (more: Grow): Grow =>
    (day, random, used) =>
      day >= 60 ? more(day, random, used) : 0.16;

  const CASES: Record<string, Case> = {
    'argus as it is': { disk: argus, grows: () => 0.16, messages: [0, 0] },
    'argus with every tenth day missing': {
      disk: argus,
      grows: () => 0.16,
      missing: 10,
      messages: [0, 0],
    },
    'vyoh as it is': { disk: vyoh, grows: () => 0.42, messages: [0, 0] },
    'one busy day of 15 GB': {
      disk: argus,
      grows: (day) => (day === 60 ? 15 : 0.1),
      messages: [0, 0],
    },
    'one busy day of 20 GB': {
      disk: argus,
      grows: (day) => (day === 60 ? 20 : 0.1),
      messages: [0, 0],
    },
    'one busy day of 40 GB, so that little is left': {
      disk: argus,
      grows: (day) => (day === 60 ? 40 : 0.16),
      messages: [1, 1],
    },
    'two busy days, then quiet': {
      disk: argus,
      grows: (day) => (day === 60 || day === 61 ? 12 : 0.02),
      messages: [1, 1],
      solved: [64, 69],
    },
    '4.4 GB a day, until a cleanup on day 65': {
      disk: argus,
      grows: (day) => (day < 60 || day > 65 ? 0.16 : day === 65 ? -40 : 4.4),
      messages: [1, 1],
      room: 23,
      solved: [65, 65],
    },
    '4.4 GB a day for five days, then quiet': {
      disk: argus,
      grows: (day) => (day >= 60 && day < 65 ? 4.4 : 0.02),
      messages: [1, 1],
      room: 23,
      solved: [66, 72],
    },
    '4 GB a day with a quiet day in every three': {
      disk: argus,
      grows: from60((day) => (day % 3 === 0 ? 0.2 : 4)),
      messages: [1, 1],
      room: 24,
    },
    '12 GB on every third day': {
      disk: argus,
      grows: from60((day) => (day % 3 === 0 ? 12 : 0)),
      messages: [1, 1],
      room: 8,
    },
    '40 GB on every third day on vyoh': {
      disk: vyoh,
      grows: from60((day) => (day % 3 === 0 ? 40 : 0)),
      messages: [1, 1],
      room: 83,
    },
    '9 GB a day on vyoh': {
      disk: vyoh,
      grows: from60(() => 9),
      messages: [1, 1],
      room: 118,
    },
    '0.5 GB a day until it is full': { disk: argus, grows: () => 0.5, messages: [1, 1], room: 7 },
    'room that hovers around 10%': {
      disk: { ...argus, from: 47.3 },
      grows: (_day, random, used) => (47.3 - used) * 0.5 + (random() - 0.5),
      messages: [1, 1],
    },
    '1.5 GB a day, and 10 GB cleaned each week': {
      disk: argus,
      grows: (day) => (day % 7 === 0 ? -9 : 1.5),
      messages: [0, 0],
    },
    // It opens, closes and comes back, and that is accepted.
    'up and down by 3 GB, with 18 GB of room': {
      disk: { ...argus, from: 36.8 },
      grows: (_day, random, used) => (36.8 - used) * 0.5 + (random() - 0.5) * 6,
      messages: [0, 6],
    },
  };

  function makeRandom(seed: number) {
    let state = seed;
    return () => {
      state = (Math.imul(state ^ (state >>> 15), 2246822519) + 0x9e3779b9) | 0;
      return ((state ^ (state >>> 13)) >>> 0) / 4294967296;
    };
  }

  /** 120 days, with four rounds in each and one at the beginning of the next. */
  function play({ disk: { size, limit, from }, grows, missing }: Case, seed: number) {
    const random = makeRandom(seed);
    const firsts: (number | null)[] = [from];
    const opened: { day: number; room: number }[] = [];
    const closed: number[] = [];
    let used = from;
    let isOpen = false;
    const look = (day: number, now: number, isNewDay: boolean) => {
      const past = Array.from({ length: DAYS_BACK }, (_, back) => {
        const before = firsts.length - 1 - DAYS_BACK + back;
        return firsts[before] ?? null;
      });
      const judged = judgeDisk({ past, used: now, size, limit, isOpen, isNewDay });
      if (judged.isOpen && !isOpen) opened.push({ day, room: judged.room });
      if (!judged.isOpen && isOpen) closed.push(day);
      isOpen = judged.isOpen;
    };
    for (let day = 1; day <= 120; day += 1) {
      const before = used;
      const more = grows(day, random, used) + (random() - 0.5) * 0.3;
      used = Math.min(size, Math.max(5, used + more));
      for (const part of [0.25, 0.5, 0.75, 1]) look(day, before + (used - before) * part, false);
      firsts.push(missing && day % missing === 0 ? null : used);
      look(day, used, true);
    }
    return { opened, closed };
  }

  test.for(Object.entries(CASES))('%s', ([, one]) => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const { opened, closed } = play(one, seed);
      const [least, most] = one.messages;
      expect(opened.length).toBeGreaterThanOrEqual(least);
      expect(opened.length).toBeLessThanOrEqual(most);
      if (one.room) expect(Math.round(opened[0]?.room ?? 0)).toBeGreaterThanOrEqual(one.room);
      if (one.solved) {
        expect(closed).toHaveLength(1);
        expect(closed[0]).toBeGreaterThanOrEqual(one.solved[0]);
        expect(closed[0]).toBeLessThanOrEqual(one.solved[1]);
      }
    }
  });
});

test('one missing day hides no pace, wherever it is', () => {
  const judge = (past: (number | null)[]) =>
    judgeDisk({ past, used: 21, size: 74.8, limit: 54.8, isOpen: false, isNewDay: true });
  expect(judge([null, null, null, 10, null, 14, 17.5])).toMatchObject({ isOpen: true });
  expect(judge([null, null, null, null, 11, null, 17.5])).toMatchObject({
    perDay: expect.any(Number),
  });
  // Two in a row do, and so does one without a day before it.
  expect(judge([null, null, 10, null, null, 14, 17.5]).perDay).toBeNull();
  expect(judge([null, null, null, null, null, 14, 17.5]).perDay).toBeNull();
});

test('a day in Brussels begins at its own midnight, also when the clock changes', () => {
  const day = (moment: string) => dayNumberOf(new Date(moment));
  expect(day('2027-01-10T22:59:59Z') + 1).toBe(day('2027-01-10T23:00:00Z'));
  // The nights of 28 March and 31 October have 23 and 25 hours.
  expect(day('2027-03-27T23:00:00Z') + 1).toBe(day('2027-03-28T22:00:00Z'));
  expect(day('2027-10-30T22:00:00Z')).toBe(day('2027-10-31T22:59:00Z'));
  expect(day('2027-10-30T22:00:00Z') + 1).toBe(day('2027-10-31T23:00:00Z'));
});

describe('a disk that fills up', () => {
  const { discord, db, run, pass, round, wait, problems, history, state } = world;
  const { shows, notified } = discord;
  const total = 74.8 * GB;
  /** What is used on argus, in GB. */
  const use = (used: number) => {
    world.out.disks = { 'vyoh-argus': { free: total - used * GB, total } };
  };
  /** The same moment of the next day, with one round. */
  const nextDay = async (used: number) => {
    use(used);
    await pass(DAY);
  };
  const kept = async () =>
    (await db.select().from(facts).where(eq(facts.type, DISK)).orderBy(asc(facts.time))).map(
      ({ outcome, data }) => [outcome, Math.round((data.used as number) / GB)],
    );
  const FIRST = 'First: `sudo du -xhd2 / | sort -h | tail -20` on vyoh-argus';
  beforeEach(world.reset);

  test('gives one message with the pace, and is solved by a cleanup', async () => {
    use(11);
    await run(1);
    for (const used of [11, 14, 17.5]) await nextDay(used);
    expect(await problems()).toEqual([]);
    await nextDay(21);

    expect(await problems()).toEqual(['disk-fills-up vyoh-argus']);
    expect(shows()).toEqual([
      `The disk of vyoh-argus fills up
It grew 10 GB in 3 days, and 34 GB is left. At that pace it refuses copies of backups in about 10 days.
${FIRST}`,
    ]);
    await run(10);
    use(12);
    await run(1);

    expect(await problems()).toEqual([]);
    expect(await history()).toEqual(['disk-fills-up vyoh-argus (solved)']);
    expect(shows()).toEqual([
      expect.stringMatching(/^The disk of vyoh-argus has enough room again, after \d+ min$/),
    ]);
    expect(notified()).toEqual(['The disk of vyoh-argus fills up']);
  });

  test('says each day how it is, without another notification', async () => {
    use(11);
    await run(1);
    for (const used of [11, 14, 17.5, 21, 25]) await nextDay(used);

    expect(shows()[0]).toContain('It grew 11 GB in 3 days, and 30 GB is left.');
    expect(notified().filter((title) => title !== 'Still open')).toHaveLength(1);
  });

  test('warns of little room at once, also on the first day', async () => {
    use(11);
    await run(1);
    use(50);
    await run(1);
    expect(shows()).toEqual([
      `The disk of vyoh-argus fills up\nOnly 4.8 GB is left until it refuses copies of backups.\n${FIRST}`,
    ]);

    // Between the two lines it stays what it was.
    use(46.5);
    await run(1);
    expect(await problems()).toHaveLength(1);
    use(45);
    await run(1);
    expect(await problems()).toEqual([]);
  });

  test('tells it when little and then nothing is left, without another notification', async () => {
    use(11);
    await run(1);
    for (const used of [11, 14, 17.5, 21]) await nextDay(used);
    use(48);
    await run(1);
    expect(shows()[0]).toContain('and 6.8 GB is left.');
    use(60);
    await run(1);
    expect(shows()[0]).toContain('Nothing is left: it refuses copies of backups.');
    const before = await kept();
    for (const used of [48, 60, 48]) {
      use(used);
      await run(1);
    }
    expect(await kept()).toEqual(before);
    expect(notified()).toEqual(['The disk of vyoh-argus fills up']);
  });

  test('is one problem with what its deployer says of it, in any order', async () => {
    const says = { outcome: 'failed', text: 'only 24.0 GB of its disk is free' } as const;
    use(11);
    await run(1);
    // Nothing of the rule yet: this is the older warning by itself.
    world.out.reports = { 'vyoh-argus': says };
    await run(1);
    expect(await problems()).toEqual(['failed vyoh-argus']);

    use(50.8);
    await run(1);
    expect(await problems()).toEqual(['disk-fills-up vyoh-argus']);
    expect(await history()).toEqual(['failed vyoh-argus (part)', 'disk-fills-up vyoh-argus']);

    world.out.reports = {};
    use(12);
    await run(1);
    world.out.reports = { 'vyoh-argus': says };
    use(50.8);
    await run(1);
    expect(await problems()).toEqual(['disk-fills-up vyoh-argus']);
    expect(await history()).toHaveLength(3);
  });

  test('waits until 9 with its message', async () => {
    use(11);
    // 23:00 in Brussels.
    await pass(10 * HOUR);
    use(60);
    await run(1);
    expect(await problems()).toEqual(['disk-fills-up vyoh-argus']);
    expect(notified()).toEqual([]);

    await pass(10 * HOUR);
    expect(notified()).toEqual(['The disk of vyoh-argus fills up']);
    expect(shows()[0]).toContain('Nothing is left: it refuses copies of backups.');
  });

  test('is one of a server without a limit of its own when it is full', async () => {
    world.out.disks = { vyoh: { free: 20 * GB, total: 250 * GB } };
    await run(1);
    expect(shows()[0]).toContain('Only 20 GB is left until it is full.');
  });

  test('is a fact once a day, and when it begins or ends', async () => {
    use(11);
    await run(30);
    use(50);
    await run(2);
    use(12);
    await run(2);
    await nextDay(12);
    expect(await kept()).toEqual([
      ['ok', 11],
      ['failed', 50],
      ['ok', 12],
      ['ok', 12],
    ]);
    const signal = await world.signal('disk', 'vyoh-argus');
    // Two days say nothing about a pace.
    expect(signal.fact?.data).toEqual({
      used: 12 * GB,
      size: total,
      limit: total - 20 * GB,
      perDay: null,
      fullOn: null,
    });
  });

  test('says when it is full, and no date that is years away', async () => {
    use(11);
    await run(1);
    for (const used of [11, 12, 13, 14]) await nextDay(used);
    const when = async () => (await world.signal('disk', 'vyoh-argus')).fact?.data;
    const { perDay, fullOn } = (await when()) ?? {};
    expect(perDay).toBeCloseTo(GB, -3);
    expect(Date.parse(fullOn as string) - world.now().getTime()).toBeCloseTo(40.8 * DAY, -4);

    for (let day = 0; day <= 8; day += 1) await nextDay(14 + day / 1000);
    const slow = (await when()) ?? {};
    expect(slow.perDay).toBeGreaterThan(0);
    expect(slow.fullOn).toBeNull();
  });

  test('counts a day that is missing as the middle of its neighbours', async () => {
    use(11);
    await run(1);
    await nextDay(11);
    await nextDay(14);
    // Pulse is away for a whole day.
    use(21);
    await world.stop(2 * DAY);
    await run(1);

    expect(shows()).toContainEqual(expect.stringContaining('It grew 10 GB in 3 days'));
  });

  test('stays what it was while its server is silent', async () => {
    use(50);
    world.out.disks.vyoh = { free: 5 * GB, total: 250 * GB };
    await run(1);
    const before = await kept();
    world.out.reporting.delete('vyoh');
    await run(10);
    expect(await problems()).toContain('disk-fills-up vyoh');
    for (let day = 0; day < 3; day += 1) await nextDay(50);

    expect(await problems()).toContain('disk-fills-up vyoh');
    // Three more of argus, and none of vyoh.
    expect(await kept()).toHaveLength(before.length + 3);
  });

  test('is not among what is missing after pulse was away', async () => {
    use(11);
    await run(1);
    use(50);
    await run(1);
    await world.stop(2 * HOUR);
    await run(1);
    expect(await problems()).toContain('disk-fills-up vyoh-argus');
    const gap = (await state()).problems.find(({ kind }) => kind === 'pulse-was-away');
    expect(gap?.parts.filter(({ type }) => type === DISK) ?? []).toEqual([]);
  });

  test('is told again after a restore of pulse, and stays open', async () => {
    use(50);
    await run(1);
    const before = await kept();
    wait(MINUTE);
    await world.send(world.fact('deployer.vyoh-argus', 'gg.vyoh.restore', 'pulse'));
    await round();
    await run(2);

    expect(await problems()).toContain('disk-fills-up vyoh-argus');
    expect((await world.signal('disk', 'vyoh-argus')).state).toBe('failed');
    expect(await kept()).toHaveLength(before.length + 1);
    expect(notified().filter((title) => title?.startsWith('The disk'))).toHaveLength(1);
  });

  test('is gone with its server', async () => {
    use(50);
    await run(1);
    const { senders } = world.lists;
    world.lists.senders = senders.filter(({ server }) => server !== 'vyoh-argus');
    await round();
    world.lists.senders = senders;
    expect(await history()).toContain('disk-fills-up vyoh-argus (gone)');
  });
});
