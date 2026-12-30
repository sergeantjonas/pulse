import type { FactType } from '../contract/fact.ts';
import { MESSAGES, type Table } from './messages/table.ts';
import { GB } from './rules/limits.ts';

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
  /** What its key opens: the state with all that is behind it, or the numbers. */
  reads: 'state' | 'metrics';
};

export type Site = {
  address: string;
  /** What is asked there. Left out, it is "/". */
  path?: string;
  /** The answers that are good. Left out, they are 200, 301 and 302. */
  expected?: number[];
  /** Left out for a site that is on no server of ours. */
  server?: string;
  /** Sites with the same group depend on one thing, such as the media server. */
  group?: string;
  /** Its place on the status page, when that is not its address under "Sites and apps". */
  page?: {
    /** The id of a group of the page. */
    group?: string;
    /** Sites with the same name are one line, and are down when all of them are. */
    name?: string;
  };
  /**
   * It is not ours. When it answers, pulse has a network, and nobody hears that it is
   * down. All of ours are on two servers, so without these a `vyoh` that is down would
   * look the same as pulse being cut off.
   */
  onlyShowsNetwork?: boolean;
};

/** Until where a disk may fill up. */
export type Room = {
  /** In bytes. With less free room than this, it does not do its work any more. */
  keepsFree: number;
  /** What it does then, such as "is full". */
  thenIt: string;
};

/** What the status page shows, and how. */
export type Page = {
  /** In the order of the page. A site without a group is in the first. */
  groups: [{ id: string; name: string }, ...{ id: string; name: string }[]];
  /** What visitors have no use for: a project for everyone by its name, a site by its address. */
  leaveOut: string[];
};

export type Lists = {
  senders: Sender[];
  /** Who may ask for the state, or for the numbers. */
  readers: Reader[];
  /** Beside the projects, which come from the reports of the deployers. */
  sites: Site[];
  page: Page;
  /** Where pulse runs. When it cannot reach that server, that says nothing about the network. */
  ownServer: string;
  /** What the deployer calls pulse. */
  ownProject: string;
  /** What a server keeps free on its disk. Left out, that may fill up completely. */
  disks: Partial<Record<string, Room>>;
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

/**
 * They go through the nginx of `vyoh` to the media server. That nginx answers "/" itself,
 * so each has a path that the program behind it has to answer.
 */
const behindPlex = (name: string, path: string, answer = 200): Site => ({
  address: `${name}.vyoh.gg`,
  path,
  expected: [answer],
  server: 'vyoh',
  group: 'media',
  page: { group: 'media', name: 'Behind Plex' },
});
const service = (address: string, path: string): Site => ({
  address,
  path,
  server: 'vyoh',
  page: { group: 'services' },
});

const SITES: Site[] = [
  { address: 'vyoh.gg', server: 'vyoh' },
  { address: 'www.vyoh.gg', server: 'vyoh' },
  { address: 'engram.vyoh.gg', server: 'vyoh' },
  service('api.vyoh.gg', '/health'),
  service('api.engram.vyoh.gg', '/health'),
  service('notify.vyoh.gg', '/health'),
  // Keycloak, for sign-in. Its own /health is closed from outside.
  {
    address: 'id.vyoh.gg',
    path: '/realms/vyoh/.well-known/openid-configuration',
    expected: [200],
    server: 'vyoh',
  },
  // nginx answers this to argus only. Not in the group of the others: those share a web server
  // that Plex does not need, and without it they would be eight problems.
  {
    address: 'plex.vyoh.gg',
    path: '/identity',
    expected: [200],
    server: 'vyoh',
    page: { group: 'media' },
  },
  behindPlex('sonarr', '/sonarr/ping'),
  behindPlex('radarr', '/radarr/ping'),
  behindPlex('bazarr', '/bazarr/api/system/ping'),
  // These two have nothing that is open, so they ask who it is.
  behindPlex('hydra', '/nzbhydra2/', 401),
  behindPlex('nzb', '/sabnzbd/', 303),
  behindPlex('deluge', '/deluge/'),
  behindPlex('tautulli', '/tautulli/status'),
  behindPlex('files', '/filebrowser/health'),
  // Made for exactly this question, by three companies with a network and a DNS of their own.
  {
    address: 'www.gstatic.com',
    path: '/generate_204',
    expected: [204],
    onlyShowsNetwork: true,
  },
  { address: 'captive.apple.com', path: '/hotspot-detect.html', onlyShowsNetwork: true },
  { address: 'cp.cloudflare.com', onlyShowsNetwork: true, expected: [200, 204] },
];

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
    {
      source: 'prism',
      server: 'vyoh',
      keyHash: '2f8d711869e635e4d6864520671ad46981f036ba3224750560af7b277eeb2f3b',
      types: { 'gg.vyoh.collecting': { nextBefore: true } },
    },
  ],
  readers: [
    {
      name: 'console',
      reads: 'state',
      keyHash: '630c9d3e78c57b6ca7579a08157a6ab0aa47f7935783e105d178e886743187a6',
    },
    // Prometheus on vyoh-argus, every minute.
    {
      name: 'prometheus',
      reads: 'metrics',
      keyHash: '64ad2b60edff327c30ac9c577453c89b59f92a6b01ac1341a5378be1fd8d07bd',
    },
  ],
  sites: SITES,
  page: {
    groups: [
      { id: 'sites', name: 'Sites and apps' },
      { id: 'services', name: 'Services' },
      { id: 'media', name: 'Media' },
    ],
    leaveOut: ['pulse', 'argus-trial', 'id.vyoh.gg'],
  },
  ownServer: 'vyoh-argus',
  ownProject: 'pulse',
  // The same as `keep_free` in `receive-backup`, in the infra repo.
  disks: { 'vyoh-argus': { keepsFree: 20 * GB, thenIt: 'refuses copies of backups' } },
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
