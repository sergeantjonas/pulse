import type { FactType } from '../contract/fact.ts';
import { MESSAGES, type Table } from './messages/table.ts';

/** Whoever has a key. Keys are random and long, so their hashes may be public. */
export type Holder = {
  /** The SHA-256 of the key, as 64 characters from 0 to f. */
  keyHash: string;
};

export type Sender = Holder & {
  /** What its facts have as `source`. */
  source: string;
  /** Where it runs. Left out for one that runs on no server of ours. */
  server?: string;
  /** What it may send, and whether that has to say before when the next one comes. */
  types: Partial<Record<FactType, { nextBefore: boolean }>>;
  /** Hears which messages wait, because it tells the owner when pulse cannot. */
  watchesPulse?: boolean;
};

export type Reader = Holder & {
  name: string;
  /** The one address that its key opens. */
  reads: 'state' | 'metrics';
};

export type Site = {
  address: string;
  /** Left out for a site that is on no server of ours. */
  server?: string;
  /** Sites with the same group depend on one thing, such as the media server. */
  group?: string;
};

export type Lists = {
  senders: Sender[];
  /** Who may ask for the state, or for the numbers. */
  readers: Reader[];
  /** Beside the projects, which come from the reports of the deployers. */
  sites: Site[];
  /** Where pulse runs. When it cannot reach that server, that says nothing about the network. */
  ownServer: string;
  /** What the deployer calls pulse. */
  ownProject: string;
  /** What is sent to Discord for each kind of problem, and with which text. */
  messages: Table;
};

/** A deployer says every minute how its server is. The rest it tells when it happens. */
const deployerOf = (server: string, keyHash: string): Sender => ({
  source: `deployer.${server}`,
  server,
  keyHash,
  types: {
    'gg.vyoh.server': { nextBefore: true },
    'gg.vyoh.container': { nextBefore: false },
    'gg.vyoh.deploy': { nextBefore: false },
    'gg.vyoh.restore': { nextBefore: false },
  },
});

/** Not one on the server of pulse: that would be gone together with it. */
const watching = (sender: Sender): Sender => ({
  ...sender,
  types: { ...sender.types, 'gg.vyoh.way-out': { nextBefore: false } },
  watchesPulse: true,
});

const backupsOf = (server: string, keyHash: string): Sender => ({
  source: `backups.${server}`,
  server,
  keyHash,
  types: { 'gg.vyoh.backups': { nextBefore: true } },
});

/** The scripts of a server, which share the program that sends what they found. */
const scriptsOf = (server: string, keyHash: string, more: Sender['types'] = {}): Sender => ({
  source: `scripts.${server}`,
  server,
  keyHash,
  // Both come from one look, so when that stays away, one of them says so.
  types: {
    'gg.vyoh.system-updates': { nextBefore: true },
    'gg.vyoh.restart': { nextBefore: false },
    ...more,
  },
});

/** Each program that starts to report adds itself here. Before that, pulse would call it late. */
export const LISTS: Lists = {
  senders: [
    watching(
      deployerOf('vyoh', '7f12fff114708bbb334c80f770d24ff3223efcfc18df01a4009f9f342b17f56c'),
    ),
    deployerOf('vyoh-argus', 'adbc191d7bef61855ee311de1d8d78ab44d097355a99814e5dd074d8389edf8d'),
    backupsOf('vyoh', '34a2ee99708bad588497cacf236992f36e93a530fcb88990b31eb2024f0e84ad'),
    backupsOf('vyoh-argus', 'b481e71a84bf7434bf2088cd87e889ab01b30827b598585777cbe1a05bec09d0'),
    // `platform backup drill`, on the laptop of the owner.
    {
      source: 'drill',
      keyHash: 'fb5364abf2ab50d953cb2c1b85121f9b646346e431fe763cd41c59cea57fbc64',
      types: { 'gg.vyoh.drill': { nextBefore: true } },
    },
    scriptsOf('vyoh', '3ed97cfcd3c6eeb84d01f27d7fa32a2e58bdb8b34a22e0cd7ee41cd914177b2c'),
    scriptsOf('vyoh-argus', 'e6845046db0eff2fa99f962103f9fa13d1b956b2fa7141796dc16e307fcb60b3', {
      'gg.vyoh.copies': { nextBefore: true },
    }),
    // `updates.yml` in the platform repo, which runs on GitHub.
    {
      source: 'update-bot',
      keyHash: '4db73c7840908fe837aceb59388a887b5150f20794876e33c19aa9729b50e294',
      types: { 'gg.vyoh.update-bot': { nextBefore: true } },
    },
  ],
  readers: [
    {
      name: 'console',
      reads: 'state',
      keyHash: '630c9d3e78c57b6ca7579a08157a6ab0aa47f7935783e105d178e886743187a6',
    },
  ],
  sites: [],
  ownServer: 'vyoh-argus',
  ownProject: 'pulse',
  messages: MESSAGES,
};

export const senderOf = (lists: Lists, source: string): Sender | undefined =>
  lists.senders.find((sender) => sender.source === source);

export const readersOf = (lists: Lists, reads: Reader['reads']): Reader[] =>
  lists.readers.filter((reader) => reader.reads === reads);

/** What the list says about a type of this sender, and nothing when it may not send that. */
export function ruleFor(
  sender: Sender | undefined,
  type: string,
): { nextBefore: boolean } | undefined {
  const types: Record<string, { nextBefore: boolean }> = sender?.types ?? {};
  return types[type];
}
