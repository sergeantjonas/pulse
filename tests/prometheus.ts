import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The one of `monitoring/numbers` in the platform repo. */
const IMAGE =
  'prom/prometheus:v3.17.0@sha256:a6f2ddb4d32d78318cb4b13444db5bc15121785be19b74599ae1067a9a20761c';

type Labels = Record<string, string>;
export type Measured = {
  name: string;
  labels: Labels;
  /** The moments, in milliseconds, each with its number. In order. */
  numbers: [at: number, value: number][];
};

const docker = (...args: string[]) =>
  execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** The real Prometheus, with only these numbers: the questions are in its language. */
export async function startPrometheus(measured: Measured[]) {
  const folder = mkdtempSync(join(tmpdir(), 'pulse-prometheus-'));
  // It runs as a user of its own there, which Linux keeps out otherwise.
  chmodSync(folder, 0o755);
  writeFileSync(join(folder, 'numbers.txt'), write(measured), { mode: 0o644 });
  // Without a source it would measure itself.
  writeFileSync(join(folder, 'settings.yaml'), 'global: {}\n', { mode: 0o644 });
  const make = 'promtool tsdb create-blocks-from openmetrics --quiet --max-block-duration=800h';
  const run =
    '/bin/prometheus --config.file=/given/settings.yaml --storage.tsdb.path=/prometheus --storage.tsdb.retention.time=180d';
  const id = docker(
    ...['run', '--detach', '--publish', '127.0.0.1::9090'],
    ...['--volume', `${folder}:/given:ro`, '--entrypoint', 'sh', IMAGE],
    ...['-c', `${make} /given/numbers.txt /prometheus && exec ${run}`],
  );
  const stop = () => {
    docker('rm', '--force', '--volumes', id);
    rmSync(folder, { recursive: true, force: true });
  };
  try {
    const address = `http://${docker('port', id, '9090/tcp').split('\n')[0]}`;
    await isReady(address, id);
    return { address: `${address}/api/v1/query_range`, stop };
  } catch (error) {
    stop();
    throw error;
  }
}

async function isReady(address: string, id: string): Promise<void> {
  for (let tries = 0; tries < 150; tries += 1) {
    const answer = await fetch(`${address}/-/ready`).catch(() => undefined);
    if (answer?.ok) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Prometheus did not start:\n${docker('logs', '--tail', '20', id)}`);
}

/** In the text form of OpenMetrics, where all of one name stand together. */
function write(measured: Measured[]): string {
  const names = Map.groupBy(measured, ({ name }) => name);
  const lines = [...names].flatMap(([name, all]) => [
    `# TYPE ${name.replace(/_total$/, '')} ${name.endsWith('_total') ? 'counter' : 'gauge'}`,
    ...all.flatMap(({ labels, numbers }) => {
      const text = Object.entries(labels).map(
        ([label, value]) => `${label}=${JSON.stringify(value)}`,
      );
      return numbers.map(([at, value]) => `${name}{${text.join()}} ${value} ${at / 1000}`);
    }),
  ]);
  return `${lines.join('\n')}\n# EOF\n`;
}
