import { DAY, HOUR, MINUTE, SECOND } from '../rules/time.ts';

// The questions to Prometheus, in its own language. Everything in it was measured once a minute.

/** How long one point is, and how many there are. */
export const PERIODS = {
  day: { step: 10 * MINUTE, count: 144 },
  week: { step: HOUR, count: 168 },
  month: { step: 2 * HOUR, count: 360 },
};
export type Period = (typeof PERIODS)[keyof typeof PERIODS];

const FROM_SERVER = 'job="server"';
/** Without the containers in which the deployer tries a new version. */
const FROM_PULSE = 'job="pulse",project!~".+_check"';

export const idle = `node_cpu_seconds_total{${FROM_SERVER},mode="idle"}`;
export const freeMemory = `node_memory_MemAvailable_bytes{${FROM_SERVER}}`;
export const allMemory = `node_memory_MemTotal_bytes{${FROM_SERVER}}`;
export const freeDisk = 'vyoh_server_disk_free_bytes{job="pulse"}';
export const allDisk = 'vyoh_server_disk_bytes{job="pulse"}';
export const received = `node_network_receive_bytes_total{${FROM_SERVER}}`;
export const sent = `node_network_transmit_bytes_total{${FROM_SERVER}}`;
export const usedByContainers = `vyoh_container_memory_bytes{${FROM_PULSE}}`;
export const secondsOfContainers = `vyoh_container_cpu_seconds_total{${FROM_PULSE}}`;
export const answerSeconds = 'vyoh_site_answer_seconds{job="pulse"}';

/** The labels that name a row. */
export const SERVER = ['server'];
export const PROJECT = ['server', 'project'];
export const ADDRESS = ['address'];

const by = (labels: string[]) => `by (${labels.join(', ')})`;
const lasting = (ms: number) => `${ms / SECOND}s`;

/** From 0 to 1. A `rate` needs two numbers, so it is over 2 minutes at least. */
export const processorOver = (ms: number) =>
  `1 - avg ${by(SERVER)} (rate(${idle}[${lasting(ms)}]))`;
export const trafficOver = (counter: string, ms: number) =>
  `sum ${by(SERVER)} (rate(${counter}[${lasting(ms)}]))`;
export const coresOfServers = `count ${by(SERVER)} (${idle})`;
/**
 * When Prometheus itself was away, it goes on with the number from before for 5 minutes. Without
 * those, this takes twice as long. What pulse no longer gives ends right away.
 */
export const memoryOfProjects = `sum ${by(PROJECT)} (${usedByContainers})`;
/**
 * In cores. Over 5 minutes, also for the highest: a report comes once a minute and is fetched
 * once a minute, so one that is late gives nothing first, and then double.
 */
export const processorOfProjects = `sum ${by(PROJECT)} (rate(${secondsOfContainers}[5m]))`;

/**
 * Of the minutes in a step. A `rate` over the whole step would count the time that was not
 * measured as time in which nothing happened. What is over 5 minutes itself is looked at
 * every 5: that misses nothing, and every minute takes twice as long.
 */
export const averageOf = (what: string, { step }: Period, every = MINUTE) =>
  `avg_over_time((${what})[${lasting(step)}:${lasting(every)}])`;
export const highestOf = (what: string, { step }: Period, every = MINUTE) =>
  `max_over_time((${what})[${lasting(step)}:${lasting(every)}])`;

/** What is not free, on average or at most. Of one number, so without looking at each minute. */
export const usedOf = (all: string, free: string, { step }: Period) =>
  `max_over_time(${all}[${lasting(step)}]) - avg_over_time(${free}[${lasting(step)}])`;
export const mostUsedOf = (all: string, free: string, { step }: Period) =>
  `max_over_time(${all}[${lasting(step)}]) - min_over_time(${free}[${lasting(step)}])`;
export const averageIn = (metric: string, { step }: Period) =>
  `avg_over_time(${metric}[${lasting(step)}])`;
export const highestIn = (metric: string, { step }: Period) =>
  `max_over_time(${metric}[${lasting(step)}])`;

export const newestIn = (metric: string, ms: number) => `last_over_time(${metric}[${lasting(ms)}])`;
export const newestOf = (what: string, ms: number, step: number) =>
  `last_over_time((${what})[${lasting(ms)}:${lasting(step)}])`;

/**
 * The moment of the first number in the last 30 days, in seconds. The rows are made first, so what
 * Prometheus has to hold at once grows with those and not with every container.
 */
export const firstOf = (metric: string, labels: string[]) =>
  `min_over_time((min ${by(labels)} (timestamp(${metric})))[${lasting(30 * DAY)}:1m])`;
/** That of the newest one. After 5 minutes, or once its source gives it no more, there is none. */
export const lastOf = (metric: string, labels: string[]) =>
  `max ${by(labels)} (timestamp(${metric}))`;

/** The moment of the newest number of each server, also when that is long ago. */
export const newestOfCollectors = `max ${by(SERVER)} (max_over_time(timestamp(${freeMemory})[1d:1m]))`;

/** A selector of our own making: what is in it can be the name of anything. */
export const select = (metric: string, labels: Record<string, string>) =>
  `${metric}{${Object.entries(labels)
    .map(([name, value]) => `${name}=${JSON.stringify(value)}`)
    .join(',')}}`;
