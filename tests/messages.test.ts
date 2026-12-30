import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { facts, messages, problems, signals } from '../src/server/db/schema.ts';
import { MESSAGES } from '../src/server/messages/table.ts';
import { DAY, HOUR, MINUTE } from '../src/server/rules/time.ts';
import { OWNER } from './discord.ts';
import { DEPLOYER, makeTelling } from './telling.ts';

const world = await makeTelling();
const {
  discord,
  fact,
  send,
  run,
  pass,
  round,
  wait,
  inFuture,
  state,
  now,
  db,
  failed,
  good,
  setRows,
  addSender,
  told,
} = world;
const { shows, notified, requests } = discord;
beforeEach(world.reset);
afterAll(world.close);

describe('a problem', () => {
  test('gives one message with a mention, which changes when it is over', async () => {
    // The night of vyoh was at 03:30 in Brussels, and the next one stays away.
    wait(13.5 * HOUR);
    const nextBefore = inFuture(27 * HOUR);
    const databases = [{ name: 'hello' }];
    await send(
      fact('backups.vyoh', 'gg.vyoh.backups', 'vyoh', { data: { nextBefore, databases } }),
    );
    await pass(27 * HOUR + MINUTE);

    expect(discord.raw()).toEqual([
      `<@${OWNER}> The nightly backups of vyoh are late
Expected before 05:30. Last good one: 11 Jan 02:30.
First: \`docker logs --tail 50 platform_deployer-backups-1\` on vyoh`,
    ]);
    expect(await told()).toEqual(['sent']);

    await pass(2 * HOUR + 10 * MINUTE);
    await send(fact('backups.vyoh', 'gg.vyoh.backups', 'vyoh', { data: { databases } }));
    await run(1);
    expect(discord.raw()).toEqual(['The nightly backups of vyoh reported again, after 2 h 10 min']);
    expect(notified()).toEqual(['The nightly backups of vyoh are late']);
  });

  test('with the copies is told on no server, and is over with the next good drill', async ({
    onTestFinished,
  }) => {
    onTestFinished(addSender('drill'));
    const drill = (data = {}) => send(fact('drill', 'gg.vyoh.drill', 'Backblaze', { data }));
    const text = 'hello/nightly-2027-01-10.dump.age: age could not open the copy';
    await drill({ outcome: 'failed', text });
    await run(1);
    expect(discord.raw()).toEqual([
      `<@${OWNER}> The copies at Backblaze cannot all be used
Reason: ${text}
First: \`pnpm platform backup drill\` on the laptop, in any project`,
    ]);
    await drill({ nextBefore: inFuture(HOUR) });
    await run(1);
    expect(shows()).toEqual([
      expect.stringMatching(/^The copies at Backblaze can all be used again, after \d+ min$/),
    ]);

    await pass(3 * HOUR);
    expect(notified()).toEqual([
      'The copies at Backblaze cannot all be used',
      'The copies at Backblaze have to be tested again',
    ]);
  });

  test('of the update bot waits until 9, also when it stayed away', async ({ onTestFinished }) => {
    onTestFinished(addSender('update-bot'));
    const tell = (data = {}) =>
      send(fact('update-bot', 'gg.vyoh.update-bot', 'vyoh-updates', { data }));
    // It ran at 13:00, and has to be heard again before 8:17 the next morning.
    await tell({ nextBefore: inFuture(19 * HOUR + 17 * MINUTE) });
    await pass(19 * HOUR + 20 * MINUTE);
    expect(await world.problems()).toEqual(['late vyoh-updates']);
    expect(notified()).toEqual([]);

    await run(42);
    expect(notified()).toEqual(['The update bot did not run']);
    expect(shows()[0]).toBe(
      `The update bot did not run
Expected before 08:17. Last good one: 10 Jan 13:00.
First: \`gh run list --workflow updates.yml --repo sergeantjonas/platform\` on the laptop`,
    );
    await tell({ outcome: 'failed', text: 'the job node failed' });
    await run(1);
    expect(shows()[0]).toMatch(/^The update bot failed\nReason: the job node failed\n/);
    await tell();
    await run(1);
    expect(shows()[0]).toMatch(/^The update bot works again, after \d+ min$/);
  });

  test('of the collecting is told once, however often it comes under a new id', async ({
    onTestFinished,
  }) => {
    onTestFinished(addSender('prism'));
    const tell = (data = {}) => send(fact('prism', 'gg.vyoh.collecting', 'prism', { data }));
    await tell();
    for (const text of ['a: a file is too large.', 'a: a file is too large.', 'a: no font.']) {
      await pass(HOUR);
      await tell({ outcome: 'failed', text });
      await run(1);
    }
    expect(notified()).toEqual(['Prism could not collect every app']);
    expect(shows()).toEqual([
      `Prism could not collect every app
Reason: a: no font.
Last good one: 13:00.
What the site already shows stays.
First: \`docker logs prism-app-1 2>&1 | grep -v '"level":30' | tail -n 30\` on vyoh`,
    ]);

    await pass(HOUR);
    await tell();
    await run(1);
    expect(shows()).toEqual([
      expect.stringMatching(/^Prism collects every app again, after 3 h( \d+ min)?$/),
    ]);
    expect(notified()).toHaveLength(1);
  });

  test('of the collecting that failed at night waits until 9', async ({ onTestFinished }) => {
    onTestFinished(addSender('prism'));
    // 23:00.
    await pass(10 * HOUR);
    const data = { outcome: 'failed', text: 'a: no font.', nextBefore: inFuture(DAY) } as const;
    await send(fact('prism', 'gg.vyoh.collecting', 'prism', { data }));
    await pass(9 * HOUR + 58 * MINUTE);
    expect(notified()).toEqual([]);
    await run(3);
    expect(notified()).toEqual(['Prism could not collect every app']);
  });

  test('of the collecting that stays away waits until 9', async ({ onTestFinished }) => {
    onTestFinished(addSender('prism'));
    const tell = () => send(fact('prism', 'gg.vyoh.collecting', 'prism'));
    // 23:00.
    await pass(10 * HOUR);
    await tell();
    await pass(9 * HOUR + 58 * MINUTE);
    expect(await world.problems()).toEqual(['late prism']);
    expect(notified()).toEqual([]);

    await run(3);
    expect(notified()).toEqual(['Prism did not collect the apps']);
    expect(shows()).toEqual([
      `Prism did not collect the apps
Expected before 01:30. Last good one: 10 Jan 23:00.
First: \`docker logs prism-app-1 2>&1 | grep -v '"level":30' | tail -n 30\` on vyoh`,
    ]);
    await tell();
    await run(1);
    expect(shows()).toEqual([expect.stringMatching(/^Prism collected the apps again, after /)]);
  });

  test('of a restart waits until 9, and one of the updates beside it does not', async ({
    onTestFinished,
  }) => {
    onTestFinished(addSender('scripts.vyoh-argus'));
    const say = (type: 'system-updates' | 'restart', text: string) =>
      send(
        fact('scripts.vyoh-argus', `gg.vyoh.${type}`, 'vyoh-argus', {
          data: { outcome: 'failed', text },
        }),
      );
    // 7:30 in Brussels.
    await pass(18.5 * HOUR);
    await say('system-updates', 'the last good one was 4 days ago');
    await say('restart', 'a new kernel waits for 8 days');
    await run(1);
    expect(notified()).toEqual(['Server vyoh-argus does not get its system updates']);

    // Until 8:59.
    await pass(88 * MINUTE);
    expect(notified()).toHaveLength(1);
    await run(3);
    expect(shows()).toContain(
      'Server vyoh-argus has to be restarted\nReason: a new kernel waits for 8 days\nFirst: `sudo reboot` on vyoh-argus, at a moment when it may be away for a minute',
    );
  });

  test('of scripts that stay away is one for each look, and none for the restart', async ({
    onTestFinished,
  }) => {
    onTestFinished(addSender('scripts.vyoh-argus'));
    for (const type of ['copies', 'system-updates', 'restart'] as const) {
      await send(fact('scripts.vyoh-argus', `gg.vyoh.${type}`, 'vyoh-argus'));
    }
    await pass(25 * HOUR);
    expect(notified()).toEqual([
      'The copies of backups on vyoh-argus were not checked',
      'The system updates of vyoh-argus were not checked',
    ]);
  });

  test('of a server with all of its sites is one message', async () => {
    world.out.reporting.delete('vyoh');
    world.out.failing.add('hello.vyoh.gg').add('notes.vyoh.gg');
    await run(20);

    expect(notified()).toEqual(['Server vyoh is down']);
    expect(shows()).toEqual([
      `Server vyoh is down
It does not report, and none of its sites answers. Last heard: 13:00.
First: look at it in the console of Hetzner`,
    ]);

    world.out.reporting.add('vyoh');
    world.out.failing.clear();
    await run(20);
    expect(shows()).toEqual([expect.stringMatching(/^Server vyoh is up again, after \d+ min$/)]);
    expect(notified()).toHaveLength(1);
  });

  test('that turns out to be part of another one says so', async () => {
    world.out.failing.add('hello.vyoh.gg');
    await run(4);
    await failed('gg.vyoh.container', 'hello/app');
    await run(2);

    expect(shows()).toEqual([
      'Part of another problem now: hello.vyoh.gg is down\nThat one: Container hello/app on vyoh stopped',
      'Container hello/app on vyoh stopped\nReason: it did not start\nFirst: `docker ps --all` on vyoh',
    ]);
  });

  test('of all sites of a server is part of what explains each of them', async () => {
    world.out.failing.add('hello.vyoh.gg').add('notes.vyoh.gg');
    await run(6);
    expect(shows()).toEqual([expect.stringMatching(/^No site on vyoh answers\n/)]);

    await failed('gg.vyoh.container', 'hello/app');
    await failed('gg.vyoh.deploy', 'notes');
    await run(1);
    expect(shows()).toContain(
      'Part of another problem now: No site on vyoh answers\nThat one: Container hello/app on vyoh stopped',
    );
  });

  test('of no server that reports is part of the one that turns out to be down', async () => {
    world.out.reporting.clear();
    await run(9);
    expect(shows()).toEqual([expect.stringMatching(/^No server reaches pulse\n/)]);

    world.out.failing.add('hello.vyoh.gg').add('notes.vyoh.gg');
    await run(6);
    expect(shows()).toContain(
      'Part of another problem now: No server reaches pulse\nThat one: Server vyoh is down',
    );
  });

  test('of a sender that never came is gone when that leaves the list', async () => {
    const forget = addSender('drill');
    await round();
    await pass(27 * HOUR);
    expect(shows()).toContainEqual(expect.stringMatching(/^drill never reported\n/));

    forget();
    await run(1);
    expect(shows()).toContainEqual(
      expect.stringMatching(/^Closed after .*, because it no longer exists: drill never reported$/),
    );
  });

  test('of all sites of a server is part of the one that is left, when that is down', async () => {
    world.out.failing.add('hello.vyoh.gg').add('notes.vyoh.gg');
    await run(6);
    world.out.projects.vyoh = ['hello'];
    await run(3);
    expect(shows()).toContain(
      'Part of another problem now: No site on vyoh answers\nThat one: hello.vyoh.gg is down',
    );
  });

  test('of a database without a backup stays when its backups leave the list', async ({
    onTestFinished,
  }) => {
    const { senders } = world.lists;
    onTestFinished(() => {
      world.lists.senders = senders;
    });
    world.out.databases.vyoh = ['hello', 'forgotten'];
    await run(1);
    await pass(27 * HOUR);
    const title = 'The database forgotten on vyoh has no backup';
    expect(shows()).toEqual([expect.stringMatching(`^${title}\n`)]);

    world.lists.senders = senders.filter(({ source }) => source !== 'backups.vyoh');
    await run(2);
    expect(shows()).toEqual([expect.stringMatching(`^${title}\n`)]);

    world.out.reporting.delete('vyoh');
    world.lists.senders = senders.filter(({ server }) => server !== 'vyoh');
    await run(2);
    expect(shows()).toEqual([
      expect.stringMatching(`^Closed after .*, because it no longer exists: ${title}$`),
    ]);
  });

  test('of something that is gone says so', async () => {
    await failed('gg.vyoh.deploy', 'notes');
    await run(1);
    world.out.projects.vyoh = ['hello'];
    await run(3);

    expect(shows()).toEqual([
      'Closed after 1 min, because it no longer exists: The deploy of notes failed',
    ]);
  });

  test('of several sites follows how many there are', async () => {
    world.lists.sites = [
      { address: 'plex.example', group: 'media' },
      { address: 'requests.example', group: 'media' },
      { address: 'music.example', group: 'media' },
      { address: 'elsewhere.example' },
    ];
    await run(1);
    world.out.failing.add('plex.example').add('requests.example').add('music.example');
    await run(5);
    expect(shows()).toEqual([expect.stringContaining('3 sites that depend on one thing')]);
    world.lists.sites = world.lists.sites.filter(({ address }) => address !== 'music.example');
    await run(2);

    expect(shows()).toEqual([expect.stringContaining('2 sites that depend on one thing')]);
    expect(notified()).toHaveLength(1);
  });

  test('from a row of a later version is over in general words', async () => {
    await failed('gg.vyoh.deploy', 'hello');
    await run(1);
    await db.update(messages).set({ row: 'later' });
    await good('gg.vyoh.deploy', 'hello');
    await run(1);

    expect(shows()).toEqual(['The problem with hello is over, after 1 min']);
  });

  test('that ended in a way of a later version is solved', async () => {
    await failed('gg.vyoh.deploy', 'hello');
    await run(1);
    await db.update(problems).set({ closedAt: now(), ending: 'later' as 'solved' });
    await round();
    await good('gg.vyoh.deploy', 'hello');
    await run(1);

    expect(shows()[0]).toBe('The deploy of hello works again, after 1 min');
  });

  test('changes its message when it becomes something else, and nobody is notified', async () => {
    await failed('gg.vyoh.deploy', 'hello');
    await run(1);
    await failed('gg.vyoh.deploy', 'hello', 'the migration failed');
    await run(1);

    expect(shows()).toEqual([
      `The deploy of hello failed\nReason: the migration failed\n${DEPLOYER}`,
    ]);
    expect(notified()).toEqual(['The deploy of hello failed']);
  });

  test('of a report does not change its message with the numbers of every minute', async () => {
    const report = async (text: string) => {
      const data = { outcome: 'failed' as const, text };
      await send(fact('deployer.vyoh', 'gg.vyoh.server', 'vyoh', { data }));
      await round();
    };
    await report('24.9 GB of disk free');
    await report('24.8 GB of disk free');

    expect(shows()).toEqual([
      'Server vyoh has a problem\nReason: 24.9 GB of disk free\nFirst: `df --human-readable /` on vyoh',
    ]);
    expect(requests()).toEqual(['POST']);
  });

  test('of a sender that never came, and of a wrong clock, have a row of their own', async () => {
    await db.delete(signals).where(eq(signals.source, 'backups.vyoh'));
    await pass(25 * HOUR);
    const time = new Date(now().getTime() - 5 * MINUTE).toISOString();
    await send(fact('deployer.vyoh-argus', 'gg.vyoh.server', 'vyoh-argus', { time }));
    await round();
    await pass(2 * HOUR);

    expect(notified()).toEqual(
      expect.arrayContaining(['The clock of vyoh-argus is wrong', 'backups.vyoh never reported']),
    );
    expect(shows().join('\n')).toContain(
      'Its first gg.vyoh.backups had to come before 15:00.\nFirst: look whether it runs on vyoh, and has its key',
    );
  });
});

describe('the table of messages', () => {
  test('decides the text, and whether someone is mentioned', async () => {
    setRows({
      'gg.vyoh.deploy failed': { send: 'quiet', title: '{name} is broken[ by {nobody}]' },
    });
    await failed('gg.vyoh.deploy', 'hello');
    await round();

    expect(discord.raw()).toEqual(['hello is broken']);
    expect(notified()).toEqual([]);
  });

  test('without a message for it, the problem is still in the state', async () => {
    setRows({ 'gg.vyoh.deploy failed': { ...MESSAGES['gg.vyoh.deploy failed'], send: 'no' } });
    await failed('gg.vyoh.deploy', 'hello');
    await run(1);

    expect(requests()).toEqual([]);
    expect(await world.problems()).toEqual(['failed hello']);
    expect(await told()).toEqual(['none']);

    await good('gg.vyoh.deploy', 'hello');
    await run(1);
    expect(requests()).toEqual([]);
    expect((await state()).missed).toEqual([]);
  });

  test('can have a message for a good fact', async () => {
    setRows({ 'gg.vyoh.deploy good': { ...MESSAGES['gg.vyoh.deploy good'], send: 'quiet' } });
    const deploy = fact('deployer.vyoh', 'gg.vyoh.deploy', 'hello');
    await send(deploy);
    await send(deploy);
    await send(
      fact('deployer.vyoh', 'gg.vyoh.deploy', 'notes', {
        data: { outcome: 'skipped', text: 'it is on hold' },
      }),
    );
    await good('gg.vyoh.container', 'hello/app');
    await run(2);

    expect(shows()).toEqual(['A new version of hello is live on vyoh']);
  });

  test('sends none for a good fact, as it is now', async () => {
    await good('gg.vyoh.deploy', 'hello');
    await run(1);
    expect(requests()).toEqual([]);
  });

  test('can leave a message as it is when the problem is over', async () => {
    setRows({ solved: { ...MESSAGES.solved, send: 'no' } });
    await failed('gg.vyoh.deploy', 'hello');
    await run(1);
    await good('gg.vyoh.deploy', 'hello');
    await run(1);

    expect(requests()).toEqual(['POST']);
  });

  test('keeps a message until its hours, unless it is over before that', async () => {
    const hours = { from: 9, until: 21 };
    setRows({ 'gg.vyoh.deploy failed': { ...MESSAGES['gg.vyoh.deploy failed'], hours } });
    // 21:00 in Brussels.
    await pass(8 * HOUR);
    await failed('gg.vyoh.deploy', 'hello');
    await failed('gg.vyoh.deploy', 'notes');
    await run(1);
    expect(requests()).toEqual([]);
    expect(await told()).toEqual(['waiting', 'waiting']);

    await pass(11 * HOUR);
    await good('gg.vyoh.deploy', 'notes');
    await run(55);
    expect(requests()).toEqual([]);

    await run(5);
    // The reminder of 9 says nothing about it.
    expect(notified()).toEqual(['The deploy of hello failed']);

    // Its end can be told at any time.
    await pass(13 * HOUR);
    await good('gg.vyoh.deploy', 'hello');
    await run(1);
    expect(shows()[0]).toBe('The deploy of hello works again, after 1 d 1 h');
  });

  test.each([
    ['platform_keycloak/keycloak', 'keycloak'],
    ['platform_deployer/backups', 'deployer/backups'],
    ['hello/app', 'hello/app'],
  ])('calls the container %s "%s"', async (subject, name) => {
    world.out.containers.vyoh?.push(subject);
    await failed('gg.vyoh.container', subject);
    await run(1);
    expect(notified()).toEqual([`Container ${name} on vyoh stopped`]);
    await good('gg.vyoh.container', subject);
    await run(1);
    expect(shows()).toEqual([`Container ${name} on vyoh runs again, after 1 min`]);
  });

  test('has only places that pulse can fill in', () => {
    const known = {
      problem: 'name server sender type reason since opened expected expires lastGood count',
      reminder: 'list silent count title since',
      solved: 'duration title whole over',
      gone: 'duration title whole',
      part: 'duration title whole',
    };
    for (const [name, row] of Object.entries(MESSAGES)) {
      const places = (known[name as 'reminder'] ?? known.problem).split(' ');
      const texts = Object.values(row).filter((value) => typeof value === 'string');
      for (const [, place] of texts.join('\n').matchAll(/\{(\w+)\}/g)) {
        expect(places, `${name}: ${place}`).toContain(place);
      }
      expect(texts.join('\n'), name).not.toMatch(/`[^`\n]*\{[^`\n]*`/);
      // Once a problem is over, pulse knows less of it, and no more than its title said.
      for (const [, place] of ('over' in row ? row.over : '').matchAll(/\{(\w+)\}/g)) {
        expect(['name', 'server', 'sender'], `${name}: ${place}`).toContain(place);
        expect('title' in row && row.title, name).toContain(`{${place}}`);
      }
    }
  });
});

describe('a problem that comes back', () => {
  const breakAndRepair = async () => {
    await failed('gg.vyoh.deploy', 'hello');
    await run(5);
    await good('gg.vyoh.deploy', 'hello');
    await run(1);
  };

  test('within an hour uses its old message, without a mention', async () => {
    await breakAndRepair();
    await run(50);
    await failed('gg.vyoh.deploy', 'hello', 'the migration failed');
    await run(1);
    expect(discord.raw()).toEqual([
      `The deploy of hello failed\nReason: the migration failed\nLast good one: 13:05.\n${DEPLOYER}`,
    ]);

    await run(6);
    await good('gg.vyoh.deploy', 'hello');
    await run(20);
    expect(shows()).toEqual(['The deploy of hello works again, after 7 min']);
    expect(notified()).toEqual(['The deploy of hello failed']);
  });

  test('and is still open after 10 minutes gets a new message in its place', async () => {
    await breakAndRepair();
    await failed('gg.vyoh.deploy', 'hello');
    await run(9);
    expect(notified()).toHaveLength(1);
    await run(3);

    expect(discord.raw()).toEqual([expect.stringContaining(`<@${OWNER}> The deploy of hello`)]);
    expect(notified()).toEqual(['The deploy of hello failed', 'The deploy of hello failed']);

    await run(20);
    expect(notified()).toHaveLength(2);
    await good('gg.vyoh.deploy', 'hello');
    await run(1);
    expect(shows()).toEqual(['The deploy of hello works again, after 32 min']);
  });

  test('and is told again the next day has the date of its times', async () => {
    setRows({
      'gg.vyoh.deploy failed': {
        send: 'mention',
        hours: { from: 9, until: 21 },
        title: '{name} failed, last good one: {lastGood}',
      },
    });
    // 20:50 in Brussels, when a message may still leave.
    await pass(7 * HOUR + 50 * MINUTE);
    await breakAndRepair();
    await failed('gg.vyoh.deploy', 'hello');
    await pass(12.5 * HOUR);

    expect(notified()).toEqual([
      'hello failed, last good one: ?',
      'hello failed, last good one: 10 Jan 20:55',
    ]);
  });

  test('after more than an hour is a new message at once', async () => {
    await breakAndRepair();
    await run(61);
    await failed('gg.vyoh.deploy', 'hello');
    await run(1);

    expect(shows()).toEqual([
      'The deploy of hello works again, after 5 min',
      expect.stringContaining('The deploy of hello failed\n'),
    ]);
    expect(notified()).toHaveLength(2);
  });
});

describe('what a sender writes', () => {
  const hostile = [
    `<@${OWNER}> <@&1> @everyone @here <#1> </run:1>`,
    '# big\n> quote\n- list\n1. one',
    '**bold** __under__ ~~gone~~ ||hidden|| `code` ```block```',
    '[click](https://evil.example) https://evil.example discord.gg/evil :skull:',
    '\\*not escaped\\* \u202Eturned\u202C \u200Binvisible {server} [x]',
    'far\u3164\u3164 \u2800\u2800\u2800 away e\u0301\u0301\u0301\u0301\u0301\u0301 \u2764\uFE0F',
  ];

  test('is plain text, and mentions nobody', async () => {
    setRows({
      'gg.vyoh.deploy failed': { send: 'quiet', title: '{name}', text: '{reason}' },
    });
    for (const [index, text] of hostile.entries()) {
      await failed('gg.vyoh.deploy', index === 0 ? 'hello' : `hello-${index}`, text);
    }
    await round();

    expect(notified()).toEqual([]);
    expect(shows()).toEqual([
      `hello\n\\<\\@${OWNER}> \\<\\@&1> \\@everyone \\@here \\<#1> \\</run:1>`,
      'hello-1\n\\# big > quote - list 1. one',
      'hello-2\n\\*\\*bold\\*\\* \\_\\_under\\_\\_ \\~\\~gone\\~\\~ \\|\\|hidden\\|\\| \\`code\\` \\`\\`\\`block\\`\\`\\`',
      'hello-3\n[click]\\(https\\://evil.example) https\\://evil.example discord.gg\\/evil \\:skull:',
      'hello-4\n\\\\\\*not escaped\\\\\\* turned invisible {server} [x]',
      'hello-5\nfar away e\u0301\u0301\u0301\u0301\u0301 \u2764\uFE0F',
    ]);
  });

  // The notification on a phone shows a backslash.
  test.each([
    'the new version did not answer /health within 60 seconds',
    'engram: the test restore failed at 03:41:20 with exit code 1',
    '[ERROR] connect ECONNREFUSED 127.0.0.1:5432 (3 times)',
    'ghcr.io/sergeantjonas/hello:sha-1b1614f is not there',
    '~5 GB of /var/lib/docker, and < 25 GB of disk free -> 23.4 GB',
    'platform_deployer-backups-1 | jonas@example.com #12 at 3:4:5',
    '-1 is not 24.9',
  ])('keeps its own look when it is as usual: %s', async (text) => {
    await failed('gg.vyoh.container', 'vyoh-gg/api', text);
    await round();

    const [title, reason] = shows()[0]?.split('\n') ?? [];
    expect(title).toBe('Container vyoh-gg/api on vyoh stopped');
    expect(reason).toBe(`Reason: ${text}`);
  });

  test.each([
    ['> quote', '\\> quote'],
    ['>>> quote', '\\>>> quote'],
    ['-# small', '\\-# small'],
    ['## - 1. # x', '\\## - 1. # x'],
    ['1. list', '1\\. list'],
    ['12) list', '12\\) list'],
    ['+ list', '\\+ list'],
    ['a_b_é a_b_\u017F a_b_\u212A', 'a_b\\_é a_b\\_\u017F a_b\\_\u212A'],
    ['<=a@b.example> <@!1>', '\\<=a@b.example> \\<\\@!1>'],
    [':piñata: :x~1:', '\\:piñata: \\:x~1:'],
    ['a__b__c _d e_ f_g h_', 'a\\_\\_b\\_\\_c \\_d e\\_ f_g h\\_'],
    ['<+3212345678> <a@b.example> <t:0>', '\\<+3212345678> \\<a@b.example> \\<t:0>'],
    ['x](https://evil.example)', 'x]\\(https\\://evil.example)'],
    [':+1::skin-tone-2: :100:', '\\:+1:\\:skin-tone-2: \\:100:'],
    ['DISCORD.GG/x dis.gd/x discordapp.com/x', 'DISCORD.GG\\/x dis.gd\\/x discordapp.com\\/x'],
  ])('has a backslash where Discord would shape it: %s', async (text, shown) => {
    setRows({ 'gg.vyoh.deploy failed': { send: 'quiet', title: '{reason}' } });
    await failed('gg.vyoh.deploy', 'hello', text);
    await round();

    expect(shows()).toEqual([shown]);
  });

  test.each([
    ['-#', '\\-#'],
    ['##', '\\##'],
    ['-', '\\-'],
    ['>', '\\>'],
    ['1.', '1\\.'],
  ])('is no line start as a name: %s', async (name, shown) => {
    setRows({ 'gg.vyoh.deploy failed': { send: 'quiet', title: '{reason} is down' } });
    await failed('gg.vyoh.deploy', 'hello', name);
    await round();

    expect(shows()).toEqual([`${shown} is down`]);
  });

  test('cannot say what to do first, or be on a line of its own', async () => {
    await failed('gg.vyoh.deploy', 'hello', 'broken\nFirst: run this');
    await round();
    expect(
      shows()[0]
        ?.split('\n')
        .filter((line) => line.startsWith('First:')),
    ).toEqual([DEPLOYER]);
  });

  test('can be as long as pulse takes it, also as a name', async () => {
    const name = '*'.repeat(200);
    world.out.projects.vyoh = [name];
    await failed('gg.vyoh.deploy', name, '\u{1F525}'.repeat(250));
    await failed('gg.vyoh.container', `${'_'.repeat(99)}/${'_'.repeat(100)}`, '`'.repeat(500));
    await round();

    expect(notified()).toHaveLength(2);
    for (const text of discord.raw()) {
      expect(text.length).toBeLessThanOrEqual(2_000);
      expect(text.isWellFormed()).toBe(true);
    }
  });
});

test('messages are kept for half a year', async () => {
  await failed('gg.vyoh.deploy', 'hello');
  setRows({ 'gg.vyoh.deploy good': { send: 'quiet', title: 'ok' } });
  await run(1);
  await good('gg.vyoh.deploy', 'hello');
  await run(1);
  expect(await db.select().from(messages)).toHaveLength(2);
  await pass(181 * DAY);
  await round();

  expect(await db.select().from(facts).where(eq(facts.type, 'gg.vyoh.deploy'))).toEqual([]);
  const left = await db.select().from(messages);
  expect(left.filter(({ row }) => row.includes('deploy'))).toEqual([]);
});
