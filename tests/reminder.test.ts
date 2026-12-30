import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { MESSAGES } from '../src/server/messages/table.ts';
import { DAY, HOUR, MINUTE } from '../src/server/rules/time.ts';
import { makeTelling } from './telling.ts';

const world = await makeTelling();
const { discord, run, pass, round, failed, good, setRows } = world;
const { shows, notified } = discord;
beforeEach(world.reset);
afterAll(world.close);

describe('the reminder', () => {
  /** From 13:00 to just before 9:00 the next morning, in Brussels. */
  const untilMorning = () => pass(20 * HOUR - 2 * MINUTE);

  test('names every morning at 9 what is still open', async () => {
    await failed('gg.vyoh.deploy', 'hello');
    await failed('gg.vyoh.container', 'notes/app');
    await run(1);
    await untilMorning();
    expect(shows()).toHaveLength(2);
    await run(3);

    expect(shows()[2]).toBe(
      `Still open
- Container notes/app on vyoh does not stay up, since 10 Jan 13:00
- The deploy of hello failed, since 10 Jan 13:00`,
    );
    await run(60);
    expect(shows()).toHaveLength(3);

    await good('gg.vyoh.deploy', 'hello');
    await pass(23 * HOUR);
    expect(shows()[3]).toBe(
      'Still open\n- Container notes/app on vyoh does not stay up, since 10 Jan 13:00',
    );
    expect(notified()).toHaveLength(4);
  });

  test('stays away when nothing is open, also when something fails later that day', async () => {
    await untilMorning();
    await run(3);
    await failed('gg.vyoh.deploy', 'hello');
    await run(60);

    expect(notified()).toEqual(['The deploy of hello failed']);
  });

  test('says how many problems have no message', async () => {
    setRows({ 'gg.vyoh.container failed': { send: 'no', title: '' } });
    await failed('gg.vyoh.deploy', 'hello');
    await failed('gg.vyoh.container', 'hello/app');
    await failed('gg.vyoh.container', 'notes/app');
    await untilMorning();
    await run(3);
    expect(shows()[1]).toBe(
      'Still open\n- The deploy of hello failed, since 10 Jan 13:00\nWithout a message: 2.',
    );

    await good('gg.vyoh.deploy', 'hello');
    await pass(DAY);
    expect(shows()[2]).toBe('Still open\nWithout a message: 2.');
  });

  test('counts what lost its message before that could leave', async () => {
    discord.fail(() => ({ status: 503 }));
    await failed('gg.vyoh.deploy', 'hello');
    await run(1);
    setRows({ 'gg.vyoh.deploy failed': { send: 'no', title: '' } });
    await untilMorning();
    discord.works();
    await run(5);

    expect(shows()).toEqual(['Still open\nWithout a message: 1.']);
  });

  test('that had to wait names what is open when it leaves', async () => {
    await failed('gg.vyoh.deploy', 'hello');
    await failed('gg.vyoh.deploy', 'notes');
    await run(1);
    await untilMorning();
    discord.fail(() => ({ status: 503 }));
    await run(10);
    await good('gg.vyoh.deploy', 'notes');
    await run(10);
    discord.works();
    await run(2);
    expect(shows()[2]).toBe('Still open\n- The deploy of hello failed, since 10 Jan 13:00');
  });

  test('leaves out what was told right before it, and names that the next day', async () => {
    const hours = { from: 9, until: 21 };
    setRows({ 'gg.vyoh.deploy failed': { ...MESSAGES['gg.vyoh.deploy failed'], hours } });
    // To 8:30 in Brussels.
    await pass(19.5 * HOUR);
    await failed('gg.vyoh.deploy', 'hello');
    await run(29);
    // It is 9:00, and the message leaves before the first round.
    world.wait(MINUTE);
    await world.tell();
    expect(notified()).toEqual(['The deploy of hello failed']);
    await run(15);
    expect(notified()).toHaveLength(1);

    await pass(DAY - 16 * MINUTE);
    await run(3);
    expect(notified()).toEqual(['The deploy of hello failed', 'Still open']);
  });

  test('names one that Discord refuses for good', async () => {
    discord.fail(({ content }) =>
      content.includes('The deploy') && !content.includes('Still open')
        ? { status: 400 }
        : undefined,
    );
    await failed('gg.vyoh.deploy', 'hello');
    await run(1);
    await untilMorning();
    await run(3);

    expect(shows()).toEqual(['Still open\n- The deploy of hello failed, since 10 Jan 13:00']);
  });

  test('is not sent when all was solved before it could leave', async () => {
    await failed('gg.vyoh.deploy', 'hello');
    await run(1);
    await untilMorning();
    discord.fail(() => ({ status: 503 }));
    await run(10);
    await good('gg.vyoh.deploy', 'hello');
    await run(1);
    discord.works();
    await run(3);

    expect(shows()).toHaveLength(1);
  });

  test('fits in one message, however much is open', async () => {
    const names = Array.from({ length: 60 }, (_, index) => `project-${index}`);
    world.out.projects.vyoh = names;
    await run(1);
    for (const name of names) await failed('gg.vyoh.deploy', name);
    await run(1);
    await untilMorning();
    await run(3);

    const reminder = shows().at(-1) ?? '';
    expect(reminder.length).toBeLessThan(1_950);
    const lines = reminder.split('\n');
    expect(lines.at(-1)).toBe(`- and ${60 - (lines.length - 2)} more`);
  });

  test('keeps to the clock of Brussels in summer', async () => {
    await pass(180 * DAY);
    await failed('gg.vyoh.deploy', 'hello');
    await round();
    // It is 14:00 there now, so 9:00 is 19 hours later.
    await pass(19 * HOUR - 2 * MINUTE);
    expect(notified()).not.toContain('Still open');
    await run(3);
    expect(notified()).toContain('Still open');
  });
});
