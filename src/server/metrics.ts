import type { Server } from '@vyoh/server';
import { metricsSchema } from '../contract/metrics.ts';
import type { Db } from './db/open.ts';
import { readSignals } from './db/read.ts';
import { checkHashes, whoAsks } from './keys.ts';
import { type Lists, readersOf } from './lists.ts';
import { answerMsOf, reportOf } from './read-data.ts';
import { isOverdue } from './rules/network.ts';
import { isReport, isSite, watch } from './rules/watch.ts';
import type { Signal } from './rules/world.ts';

/**
 * The numbers of the newest reports and checks, for Prometheus, in the form that it reads.
 * What is late has none, so that an old number does not look like a new one.
 */
export const metrics = (db: Db, lists: Lists, now: () => Date) => async (app: Server) => {
  checkHashes(lists.readers);
  app.get(
    '/metrics',
    {
      // It comes every minute.
      logLevel: 'warn',
      schema: { response: { 200: metricsSchema } },
      onRequest: async (request) => {
        whoAsks(readersOf(lists, 'metrics'), request);
      },
    },
    async (_request, reply) => {
      const read = await db.transaction(readSignals, { accessMode: 'read only' });
      const heard = watch({ lists, ...read }).filter((one) => !isOverdue(one, now()));
      const reports = heard.filter(isReport).flatMap(({ signal }) => signal ?? []);
      const checks = heard.filter(isSite).flatMap(({ signal }) => signal ?? []);
      reply.header('cache-control', 'no-store');
      return reply.type('text/plain; version=0.0.4; charset=utf-8').send(write(reports, checks));
    },
  );
};

type Sample = { labels: Record<string, string>; value: number | undefined };
type Metric = { name: string; type: 'gauge' | 'counter'; help: string; samples: Sample[] };

function write(reports: Signal[], checks: Signal[]): string {
  // The labels last: a report can have any field, also one with that name.
  const servers = reports.map((report) => ({
    ...reportOf(report),
    labels: { server: report.subject },
  }));
  const containers = servers.flatMap(({ labels, containers }) =>
    containers.map((container) => {
      const [project = '', ...own] = container.name.split('/');
      return { ...container, labels: { ...labels, project, container: own.join('/') } };
    }),
  );
  const ofServers = (read: (one: (typeof servers)[number]) => number | undefined) =>
    servers.map((one) => ({ labels: one.labels, value: read(one) }));
  const ofContainers = (read: (one: (typeof containers)[number]) => number | undefined) =>
    containers.map((one) => ({ labels: one.labels, value: read(one) }));

  const all: Metric[] = [
    {
      name: 'vyoh_server_disk_free_bytes',
      type: 'gauge',
      help: 'Free room on the disk of a server.',
      samples: ofServers(({ disk }) => disk?.free),
    },
    {
      name: 'vyoh_server_disk_bytes',
      type: 'gauge',
      help: 'The size of that disk.',
      samples: ofServers(({ disk }) => disk?.total),
    },
    {
      name: 'vyoh_server_memory_available_bytes',
      type: 'gauge',
      help: 'What programs on a server can still get.',
      samples: ofServers(({ memory }) => memory?.available),
    },
    {
      name: 'vyoh_server_memory_bytes',
      type: 'gauge',
      help: 'The memory of a server.',
      samples: ofServers(({ memory }) => memory?.total),
    },
    {
      name: 'vyoh_container_memory_bytes',
      type: 'gauge',
      help: 'What a container uses, without the files that the kernel can let go.',
      samples: ofContainers(({ memory }) => memory),
    },
    {
      name: 'vyoh_container_memory_limit_bytes',
      type: 'gauge',
      help: 'What it may use at most.',
      samples: ofContainers(({ memoryLimit }) => memoryLimit),
    },
    {
      name: 'vyoh_container_cpu_seconds_total',
      type: 'counter',
      help: 'How long it used a core since it started.',
      samples: ofContainers(({ cpuSeconds }) => cpuSeconds),
    },
    {
      name: 'vyoh_container_restarts_total',
      type: 'counter',
      help: 'How often Docker started it again.',
      samples: ofContainers(({ restarts }) => restarts),
    },
    {
      name: 'vyoh_site_answer_seconds',
      type: 'gauge',
      help: 'How long the last check of a site waited for its answer, over a new connection. A redirect counts as one. A site that did not answer well has none.',
      samples: checks.map((check) => {
        const ms = answerMsOf(check);
        return { labels: { address: check.subject }, value: ms === undefined ? ms : ms / 1000 };
      }),
    },
  ];
  return all.map(writeOne).join('');
}

function writeOne({ name, type, help, samples }: Metric): string {
  const lines = samples
    .filter(({ value }) => value !== undefined)
    .map(({ labels, value }) => `${name}{${writeLabels(labels)}} ${value}\n`);
  return lines.length === 0
    ? ''
    : `# HELP ${name} ${help}\n# TYPE ${name} ${type}\n${lines.join('')}`;
}

const writeLabels = (labels: Record<string, string>) =>
  Object.entries(labels)
    .map(([name, value]) => `${name}="${value.replace(/["\\]/g, '\\$&').replaceAll('\n', '\\n')}"`)
    .join(',');
