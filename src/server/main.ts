import { join } from 'node:path';
import { start } from '@vyoh/server';
import { buildApp } from './app.ts';
import { readDiscord } from './messages/discord.ts';
import { readNumbersKey } from './numbers/prometheus.ts';
import { readOutsideCheck } from './outside-check.ts';

const webRoot = join(import.meta.dirname, '../../dist/web');
const discord = readDiscord(process.env);
const outsideCheck = readOutsideCheck(process.env);
const numbers = { address: 'https://logs.vyoh.gg/read/numbers', key: readNumbersKey(process.env) };
const hasExamples = process.env.EXAMPLE_SECRETS === 'true';
await start(
  buildApp({
    ...{ webRoot, hasRounds: true, discord, outsideCheck },
    // The key of a laptop is an example, and would only be refused there.
    ...(!hasExamples && { numbers }),
  }),
);
