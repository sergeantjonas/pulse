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
  /** Who may ask for the state. */
  readers: (Holder & { name: string })[];
  /** Beside the projects, which come from the reports of the deployers. */
  sites: Site[];
  /** Where pulse runs. When it cannot reach that server, that says nothing about the network. */
  ownServer: string;
  /** What the deployer calls pulse. */
  ownProject: string;
  /** What is sent to Discord for each kind of problem, and with which text. */
  messages: Table;
};

/** Each program that starts to report adds itself here. Before that, pulse would call it late. */
export const LISTS: Lists = {
  senders: [
    {
      // For one fact by hand, to see a first message at Discord. It goes after that.
      source: 'by-hand',
      server: 'vyoh-argus',
      keyHash: 'd19af7ac9ab3df83872fecc398d6f304af21ef54356e2effd6049b76f8a29d03',
      types: { 'gg.vyoh.deploy': { nextBefore: true } },
    },
  ],
  readers: [],
  sites: [],
  ownServer: 'vyoh-argus',
  ownProject: 'pulse',
  messages: MESSAGES,
};

export const senderOf = (lists: Lists, source: string): Sender | undefined =>
  lists.senders.find((sender) => sender.source === source);

/** What the list says about a type of this sender, and nothing when it may not send that. */
export function ruleFor(
  sender: Sender | undefined,
  type: string,
): { nextBefore: boolean } | undefined {
  const types: Record<string, { nextBefore: boolean }> = sender?.types ?? {};
  return types[type];
}
