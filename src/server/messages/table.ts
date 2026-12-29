import type { FactType } from '../../contract/fact.ts';
import type { OwnKind } from '../rules/board.ts';
import type { CERTIFICATE, COLLECTOR, DISK, SITE } from '../rules/fact.ts';

/** From the first hour on, and before the last one. By the clock of Brussels. */
export type Hours = { from: number; until: number };

export type Row = {
  /** "no" only stops the message: the problem stays in the state. */
  send: 'no' | 'quiet' | 'mention';
  /** When a new message may leave. Outside these hours it waits. Left out, it is always. */
  hours?: Hours;
  title: string;
  /** What comes under the title. */
  text?: string;
};

/** What becomes of a message that was sent. A change mentions nobody. */
export type Ending = { send: 'no' | 'quiet'; title: string; text?: string };

/** It leaves once a day, at the first of its hours. */
export type Reminder = Row & { hours: Hours; item: string; rest: string };

// A server reports every minute, so a good report is no news.
type Told = Exclude<FactType, 'gg.vyoh.server'>;
export type GoodRow = `${Told | typeof CERTIFICATE | typeof DISK | typeof COLLECTOR} good`;
export type ProblemRow =
  | `${Told} ${'failed' | 'late'}`
  | `${'gg.vyoh.server' | typeof SITE | typeof COLLECTOR} failed`
  | 'clock-off'
  | 'never-heard'
  | OwnKind
  | 'other';

export type Table = Record<GoodRow | ProblemRow, Row> & {
  reminder: Reminder;
  solved: Ending;
  gone: Ending;
  part: Ending;
};

/** For what can wait until the owner is awake. */
const BY_DAY: Hours = { from: 9, until: 21 };

const DEPLOYER = 'First: `docker logs --tail 50 platform_deployer-deployer-1` on {server}';
const BACKUPS = 'First: `docker logs --tail 50 platform_deployer-backups-1` on {server}';
const DRILL = 'First: `pnpm platform backup drill` on the laptop, in any project';
const COPIES = 'First: `sudo journalctl --unit tend-backups --lines 20` on {server}';
const SYSTEM_UPDATES =
  'First: `sudo journalctl --unit apt-daily --unit apt-daily-upgrade --lines 40` on {server}';
const CHECK_UPDATES = 'First: `sudo journalctl --unit check-updates --lines 20` on {server}';
const UPDATE_BOT =
  'First: `gh run list --workflow updates.yml --repo sergeantjonas/platform` on the laptop';
const CONTAINERS = 'First: `docker ps --all` on {server}';
// Never without a word before it: a sender could write "First: ..." there.
const REASON = 'Reason: {reason}';
const LATE = 'Expected before {expected}.[ Last good one: {lastGood}.]';
const MISSING = 'This closes by itself once all that is late has reported again.';

/**
 * Every message that pulse can send. Nothing else decides whether there is one, or
 * holds a text of it. A word between { and } is a place, which `words.ts` fills in as
 * plain text. What stands between [ and ] is left out when pulse has nothing for a
 * place in it. Between backticks a place would show its backslashes, so keep it out.
 */
export const MESSAGES: Table = {
  'gg.vyoh.container good': { send: 'no', title: 'Container {name} on {server} runs again' },
  'gg.vyoh.container failed': {
    send: 'mention',
    title: 'Container {name} on {server} does not stay up',
    text: `${REASON}\n${CONTAINERS}`,
  },
  'gg.vyoh.container late': {
    send: 'mention',
    title: 'Container {name} on {server} is late to report',
    text: `${LATE}\n${CONTAINERS}`,
  },
  'gg.vyoh.deploy good': { send: 'no', title: 'A new version of {name} is live on {server}' },
  'gg.vyoh.deploy failed': {
    send: 'mention',
    title: 'The deploy of {name} failed',
    text: `${REASON}\n[Last good one: {lastGood}.]\n${DEPLOYER}`,
  },
  'gg.vyoh.deploy late': {
    send: 'mention',
    title: 'The deploy of {name} is late',
    text: `${LATE}\n${DEPLOYER}`,
  },
  'gg.vyoh.restore good': { send: 'no', title: 'The database of {name} is restored' },
  'gg.vyoh.restore failed': {
    send: 'mention',
    title: 'The restore of the database of {name} failed',
    text: `${REASON}\n${DEPLOYER}`,
  },
  'gg.vyoh.restore late': {
    send: 'mention',
    title: 'The restore of the database of {name} is late',
    text: `${LATE}\n${DEPLOYER}`,
  },
  'gg.vyoh.backups good': { send: 'no', title: 'Nightly backups of {name} are done' },
  'gg.vyoh.backups failed': {
    send: 'mention',
    title: 'Nightly backups of {name} failed',
    text: `${REASON}\n[Last good one: {lastGood}.]\n${BACKUPS}`,
  },
  'gg.vyoh.backups late': {
    send: 'mention',
    title: 'Nightly backups of {name} are late',
    text: `${LATE}\n${BACKUPS}`,
  },
  'gg.vyoh.drill good': { send: 'no', title: 'The copies at {name} can be used' },
  'gg.vyoh.drill failed': {
    send: 'mention',
    title: 'The copies at {name} cannot all be used',
    text: `${REASON}\n[Last good one: {lastGood}.]\n${DRILL}`,
  },
  'gg.vyoh.drill late': {
    send: 'mention',
    title: 'The copies at {name} have to be tested again',
    text: `${LATE}\n${DRILL}`,
  },
  'gg.vyoh.copies good': { send: 'no', title: 'The copies of backups on {name} are all there' },
  'gg.vyoh.copies failed': {
    send: 'mention',
    title: 'Something is wrong with the copies of backups on {name}',
    text: `${REASON}\n[Last good one: {lastGood}.]\n${COPIES}`,
  },
  'gg.vyoh.copies late': {
    send: 'mention',
    title: 'Nobody looked at the copies of backups on {name}',
    text: `${LATE}\n${COPIES}`,
  },
  'gg.vyoh.system-updates good': { send: 'no', title: '{name} gets its system updates' },
  'gg.vyoh.system-updates failed': {
    send: 'mention',
    title: '{name} does not get its system updates',
    text: `${REASON}\n${SYSTEM_UPDATES}`,
  },
  'gg.vyoh.system-updates late': {
    send: 'mention',
    title: 'Nobody looked at the system updates of {name}',
    text: `${LATE}\n${CHECK_UPDATES}`,
  },
  'gg.vyoh.restart good': { send: 'no', title: '{name} needs no restart' },
  'gg.vyoh.restart failed': {
    send: 'mention',
    hours: BY_DAY,
    title: '{name} has to be restarted',
    text: `${REASON}\nFirst: \`sudo reboot\` on {name}, at a moment when it may be away for a minute`,
  },
  'gg.vyoh.restart late': {
    send: 'mention',
    hours: BY_DAY,
    title: 'Nobody looked whether {name} has to be restarted',
    text: `${LATE}\n${CHECK_UPDATES}`,
  },
  'gg.vyoh.update-bot good': { send: 'no', title: 'The update bot did its work' },
  'gg.vyoh.update-bot failed': {
    send: 'mention',
    hours: BY_DAY,
    title: 'The update bot failed',
    text: `${REASON}\n[Last good one: {lastGood}.]\n${UPDATE_BOT}`,
  },
  'gg.vyoh.update-bot late': {
    send: 'mention',
    hours: BY_DAY,
    title: 'The update bot did not run',
    text: `${LATE}\n${UPDATE_BOT}`,
  },
  'gg.vyoh.way-out good': { send: 'no', title: '{sender} can use {name} again' },
  'gg.vyoh.way-out failed': {
    send: 'mention',
    title: '{sender} cannot use {name}',
    text: `${REASON}\nIt is there for when pulse cannot tell you something.\nFirst: look at the address that {sender} has for it`,
  },
  'gg.vyoh.way-out late': {
    send: 'mention',
    title: '{sender} did not look at {name}',
    text: `${LATE}\n${DEPLOYER}`,
  },
  'gg.vyoh.server failed': {
    send: 'mention',
    title: 'Server {name} says that something is wrong',
    text: `${REASON}\nFirst: \`df --human-readable /\` on {name}`,
  },
  'gg.vyoh.site failed': {
    send: 'mention',
    title: '{name} is down',
    text: `[${REASON}\n]Since {since}.\n[${CONTAINERS}]`,
  },
  'clock-off': {
    send: 'mention',
    title: 'The clock of {name} is wrong',
    text: 'It is more than a minute away from that of pulse.\nFirst: `timedatectl` on {name}',
  },
  'never-heard': {
    send: 'mention',
    title: '{sender} never reported',
    text: 'Its first {type} had to come before {expected}.\nFirst: look whether it runs[ on {server}], and has its key',
  },
  'server-down': {
    send: 'mention',
    title: 'Server {name} is down',
    text: 'It does not report, and none of its sites answers. Last heard: {since}.\nFirst: look at it in the console of Hetzner',
  },
  'deployer-silent': {
    send: 'mention',
    title: 'The deployer of {name} is silent',
    text: 'The server itself still runs. Last heard: {since}.\nFirst: `docker logs --tail 50 platform_deployer-deployer-1` on {name}',
  },
  'server-silent': {
    send: 'mention',
    title: 'Server {name} is silent',
    text: 'Pulse cannot tell whether it is down, or only its deployer. Last heard: {since}.\nFirst: try to sign in on {name}',
  },
  'sites-down': {
    send: 'mention',
    title: 'No site on {name} answers',
    text: 'The server itself still reports. Down since {since}: {count} sites.\nFirst: `systemctl status nginx` on {name}',
  },
  'group-down': {
    send: 'mention',
    title: 'No site of the group {name} answers',
    text: 'Down since {since}: {count} sites that depend on one thing.\nFirst: look at what they share',
  },
  'nothing-arrives': {
    send: 'mention',
    title: 'No server reaches pulse',
    text: 'Pulse does reach other sites. Last heard: {since}.\nFirst: `systemctl status nginx` on {server}',
  },
  'cut-off': {
    send: 'mention',
    title: 'Pulse reaches nothing outside {server}',
    text: 'Since {since}. Until that is over, it is quiet about everything else.\nFirst: look at the network of {server} in the console of Hetzner',
  },
  'checks-late': {
    send: 'mention',
    title: 'Pulse does not check the sites any more',
    text: 'Since {since}.\nFirst: `docker logs --tail 50 pulse-app-1` on {server}',
  },
  'gg.vyoh.certificate good': { send: 'no', title: 'The certificate of {name} is fine' },
  'certificate-runs-out': {
    send: 'mention',
    hours: BY_DAY,
    title: 'The certificate of {name} was not renewed',
    text: 'It runs out on {expires}. Sites that use it: {count}.\nFirst: `sudo certbot renew`[ on {server}]',
  },
  'gg.vyoh.disk good': { send: 'no', title: 'The disk of {name} has room' },
  'disk-fills-up': {
    send: 'mention',
    hours: BY_DAY,
    title: 'The disk of {name} fills up',
    // Without a word before the reason: pulse wrote this one, and no sender can.
    text: '{reason}\nFirst: `sudo du -xhd2 / | sort -h | tail -20` on {name}',
  },
  'gg.vyoh.collector good': { send: 'no', title: 'The collector of {name} sends its numbers' },
  'gg.vyoh.collector failed': {
    send: 'mention',
    hours: BY_DAY,
    title: 'The collector of {name} sends nothing',
    text: `${REASON}\nThe graphs of {name} stand still, and its logs may be missing too.\nFirst: \`docker logs --tail 50 platform_collector-collector-1\` on {name}`,
  },
  'database-without-backup': {
    send: 'mention',
    title: 'The database {name} on {server} has no backup',
    text: `No nightly round looked at it since {since}.\n${BACKUPS}`,
  },
  'pulse-was-away': {
    send: 'mention',
    title: 'Pulse was away',
    text: `From {since} until {opened}. What was reported in that time can be missing.\n${MISSING}`,
  },
  'pulse-was-cut-off': {
    send: 'mention',
    title: 'Pulse was cut off',
    text: `From {since} until {opened}. What was reported in that time can be missing.\n${MISSING}`,
  },
  'pulse-was-restored': {
    send: 'mention',
    title: 'The database of pulse was restored',
    text: `What was reported from {since} until {opened} is lost.\n${MISSING}`,
  },
  'nothing-arrived': {
    send: 'mention',
    title: 'Something still did not report',
    text: `Nothing reached pulse for a while after {since}, and not everything came in later.\n${MISSING}`,
  },
  // After going back to an older version, a problem can be of a kind that it does not know.
  other: {
    send: 'mention',
    title: 'Something is wrong[ with {name}]',
    text: '[Reason: {reason}\n]Since {since}. This version of pulse has no message for it.',
  },
  reminder: {
    send: 'mention',
    hours: BY_DAY,
    title: 'Still open',
    text: '[{list}]\n[Without a message: {silent}.]',
    item: '- {title}, since {since}',
    rest: '- and {count} more',
  },
  solved: { send: 'quiet', title: 'Solved after {duration}: {title}' },
  gone: { send: 'quiet', title: 'No longer there, after {duration}: {title}' },
  part: {
    send: 'quiet',
    title: 'Part of another problem now: {title}',
    text: '[That one: {whole}]',
  },
};
