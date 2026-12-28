import { join } from 'node:path';
import { start } from '@vyoh/server';
import { buildApp } from './app.ts';
import { readDiscord } from './messages/discord.ts';
import { readOutsideCheck } from './outside-check.ts';

const webRoot = join(import.meta.dirname, '../../dist/web');
const discord = readDiscord(process.env);
const outsideCheck = readOutsideCheck(process.env);
await start(buildApp({ webRoot, hasRounds: true, discord, outsideCheck }));
