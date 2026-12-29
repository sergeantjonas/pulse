import type * as z from 'zod/mini';
import type * as contract from '../../contract/numbers.ts';
import { DAY, MINUTE } from '../rules/time.ts';
import type { Keep } from './keep.ts';
import {
  asMs,
  asShare,
  byLabels,
  type Found,
  lessShort,
  momentOf,
  nameOf,
  shareOf,
  short,
  write,
  writeOne,
} from './lists.ts';
import type { Moments, Series } from './prometheus.ts';
import * as q from './questions.ts';

/** It costs as much as a graph of a month, and only something new changes it. */
const SINCE_IS_KEPT = 10 * MINUTE;

/** What pulse itself knows of now. */
export type Known = {
  servers: string[];
  /** By the newest report of each server. */
  reports: { server: string; projects: { name: string }[]; containers: { name: string }[] }[];
  addresses: string[];
};
export type Question = {
  now: Date;
  known: Known;
  ask: (question: string, moments: Moments) => Promise<Series[]>;
  keep: Keep;
};
type Answer<Schema extends z.core.$ZodType> = Promise<z.input<Schema>>;

/** Up to the last step that is complete. A step always starts at a multiple of its length. */
function momentsOf({ step, count }: q.Period, now: Date): Moments {
  const last = Math.floor(now.getTime() / step) * step;
  // Each moment is the end of a step, because a question looks back.
  return { first: last - (count - 1) * step, last, step };
}
const timeOf = ({ first, step }: Moments) => ({
  from: new Date(first - step).toISOString(),
  stepSeconds: step / 1000,
});
const onlyAt = (at: number): Moments => ({ first: at, last: at, step: MINUTE });

/** Waits for all of them, each under its name. */
async function together<T extends Record<string, unknown>>(asked: T) {
  const names = Object.keys(asked);
  const found = await Promise.all(Object.values(asked));
  return Object.fromEntries(names.map((name, at) => [name, found[at]])) as {
    [Name in keyof T]: Awaited<T[Name]>;
  };
}

function open({ ask, keep, now }: Question, labels: string[], at = now.getTime()) {
  const lists = async (question: string, moments: Moments) =>
    byLabels(await ask(question, moments), labels);
  return {
    lists,
    /** The one number of each row. */
    once: async (question: string, by = labels) => {
      const found = byLabels(await ask(question, onlyAt(at)), by);
      return (name: string) => found.get(name)?.[0] ?? null;
    },
    /** Since when there are numbers of a row. The first of them counts. */
    since: (...metrics: string[]) =>
      keep(`since ${metrics.join()}`, SINCE_IS_KEPT, async () => {
        const found = await Promise.all(
          metrics.map((metric) => lists(q.firstOf(metric, labels), onlyAt(now.getTime()))),
        );
        return (name: string) => {
          const firsts = found.flatMap((one) => one.get(name)?.[0] ?? []);
          return firsts.length === 0 ? null : momentOf(Math.min(...firsts));
        };
      }),
  };
}

export async function ofServers(
  question: Question,
  period: q.Period,
): Answer<typeof contract.serverNumbersSchema> {
  const moments = momentsOf(period, question.now);
  const { lists, once, since } = open(question, q.SERVER, moments.last);
  const over = (what: string) => lists(what, moments);
  const whole = period.step * period.count;
  const processor = q.processorOver(2 * MINUTE);
  const received = q.trafficOver(q.received, 2 * MINUTE);
  const sent = q.trafficOver(q.sent, 2 * MINUTE);
  const found = await together({
    processor: over(q.averageOf(processor, period)),
    processorHighest: over(q.highestOf(processor, period)),
    memory: over(q.usedOf(q.allMemory, q.freeMemory, period)),
    memoryHighest: over(q.mostUsedOf(q.allMemory, q.freeMemory, period)),
    disk: over(q.usedOf(q.allDisk, q.freeDisk, period)),
    received: over(q.averageOf(received, period)),
    receivedHighest: over(q.highestOf(received, period)),
    sent: over(q.averageOf(sent, period)),
    sentHighest: over(q.highestOf(sent, period)),
    cores: once(q.newestOf(q.coresOfServers, whole, period.step)),
    allMemory: once(q.newestIn(q.allMemory, whole)),
    allDisk: once(q.newestIn(q.allDisk, whole)),
    since: since(q.freeMemory, q.freeDisk),
  });
  return {
    ...timeOf(moments),
    servers: question.known.servers.map((name) => {
      const list = (lists: Found, change = short) => write(lists.get(name), period.count, change);
      return {
        name,
        since: found.since(name),
        cores: found.cores(name),
        memoryBytes: found.allMemory(name),
        diskBytes: found.allDisk(name),
        processor: list(found.processor, asShare),
        processorHighest: list(found.processorHighest, asShare),
        memoryUsedBytes: list(found.memory),
        memoryUsedBytesHighest: list(found.memoryHighest),
        diskUsedBytes: list(found.disk, lessShort),
        receivedBytesPerSecond: list(found.received),
        receivedBytesPerSecondHighest: list(found.receivedHighest),
        sentBytesPerSecond: list(found.sent),
        sentBytesPerSecondHighest: list(found.sentHighest),
      };
    }),
  };
}

export async function ofProjects(
  question: Question,
  period: q.Period,
): Answer<typeof contract.projectNumbersSchema> {
  const moments = momentsOf(period, question.now);
  const { lists, once, since } = open(question, q.PROJECT, moments.last);
  const over = (what: string) => lists(what, moments);
  const whole = period.step * period.count;
  const found = await together({
    memory: over(q.averageOf(q.memoryOfProjects, period)),
    memoryHighest: over(q.highestOf(q.memoryOfProjects, period)),
    processor: over(q.averageOf(q.processorOfProjects, period, 5 * MINUTE)),
    processorHighest: over(q.highestOf(q.processorOfProjects, period, 5 * MINUTE)),
    cores: once(q.newestOf(q.coresOfServers, whole, period.step), q.SERVER),
    since: since(q.usedByContainers),
  });
  return {
    ...timeOf(moments),
    projects: rowsOf(question.known, found.memory, found.processor).map((row) => {
      const list = (lists: Found, change = short) =>
        write(lists.get(row.key), period.count, change);
      const share = shareOf(found.cores(row.server));
      return {
        name: row.name,
        server: row.server,
        onList: row.onList,
        since: found.since(row.key),
        memoryUsedBytes: list(found.memory),
        memoryUsedBytesHighest: list(found.memoryHighest),
        processor: list(found.processor, share),
        processorHighest: list(found.processorHighest, share),
      };
    }),
  };
}

export async function ofSites(
  question: Question,
  period: q.Period,
): Answer<typeof contract.siteNumbersSchema> {
  const moments = momentsOf(period, question.now);
  const { lists, since } = open(question, q.ADDRESS);
  const found = await together({
    answers: lists(q.averageIn(q.answerSeconds, period), moments),
    since: since(q.answerSeconds),
  });
  return {
    ...timeOf(moments),
    sites: question.known.addresses.map((address) => ({
      address,
      since: found.since(address),
      answerMs: write(found.answers.get(address), period.count, asMs),
    })),
  };
}

export async function ofNow(question: Question): Answer<typeof contract.numbersNowSchema> {
  const { known, now } = question;
  const servers = open(question, q.SERVER);
  const projects = open(question, q.PROJECT);
  const sites = open(question, q.ADDRESS);
  const minutes = 5 * MINUTE;
  const found = await together({
    time: servers.once(q.lastOf(q.idle, q.SERVER)),
    processor: servers.once(q.processorOver(minutes)),
    received: servers.once(q.trafficOver(q.received, minutes)),
    sent: servers.once(q.trafficOver(q.sent, minutes)),
    // How many it has does not change when its collector is silent.
    cores: servers.once(q.newestOf(q.coresOfServers, DAY, minutes)),
    timeOfProjects: projects.once(q.lastOf(q.secondsOfContainers, q.PROJECT)),
    projects: projects.lists(q.processorOfProjects, onlyAt(now.getTime())),
    timeOfSites: sites.once(q.lastOf(q.answerSeconds, q.ADDRESS)),
    sites: sites.once(q.answerSeconds),
  });
  return {
    servers: known.servers.map((name) => ({
      name,
      at: momentOf(found.time(name)),
      processor: writeOne(found.processor(name), asShare),
      receivedBytesPerSecond: writeOne(found.received(name), short),
      sentBytesPerSecond: writeOne(found.sent(name), short),
    })),
    projects: rowsOf(known, found.projects).map(({ key, name, server }) => ({
      name,
      server,
      at: momentOf(found.timeOfProjects(key)),
      processor: writeOne(found.projects.get(key)?.[0], shareOf(found.cores(server))),
    })),
    sites: known.addresses.map((address) => ({
      address,
      at: momentOf(found.timeOfSites(address)),
      answerMs: writeOne(found.sites(address), asMs),
    })),
  };
}

export async function ofContainer(
  { ask, now }: Question,
  server: string,
  name: string,
): Answer<typeof contract.containerNumbersSchema> {
  const period = q.PERIODS.day;
  const moments = momentsOf(period, now);
  // As `metrics.ts` splits it.
  const [project = '', ...own] = name.split('/');
  const labels = { job: 'pulse', server, project, container: own.join('/') };
  const used = q.select('vyoh_container_memory_bytes', labels);
  const limit = q.select('vyoh_container_memory_limit_bytes', labels);
  const found = await together({
    used: ask(q.averageIn(used, period), moments),
    highest: ask(q.highestIn(used, period), moments),
    limit: ask(q.newestIn(limit, DAY), onlyAt(now.getTime())),
  });
  return {
    ...timeOf(moments),
    memoryLimitBytes: found.limit[0]?.values[0] ?? null,
    memoryUsedBytes: write(found.used[0]?.values, period.count, short),
    memoryUsedBytesHighest: write(found.highest[0]?.values, period.count, short),
  };
}

type Row = { key: string; server: string; name: string; onList: boolean };

/** The projects of the lists, and all others that have a number here. */
function rowsOf({ reports }: Known, ...found: Found[]): Row[] {
  const rows = new Map<string, Row>();
  const add = (server: string, name: string, onList: boolean) => {
    const key = nameOf(server, name);
    if (!rows.has(key)) rows.set(key, { key, server, name, onList });
  };
  for (const { server, projects } of reports) {
    for (const { name } of projects) add(server, name, true);
  }
  for (const key of found.flatMap((one) => [...one.keys()])) {
    const [server = '', name = ''] = key.split('\0');
    add(server, name, false);
  }
  return [...rows.values()].sort((one, other) => (one.key < other.key ? -1 : 1));
}
