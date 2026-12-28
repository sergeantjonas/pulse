import { join } from 'node:path';
import { start } from '@vyoh/server';
import { buildApp } from './app.ts';
import { readDiscord } from './messages/discord.ts';

const webRoot = join(import.meta.dirname, '../../dist/web');
await start(buildApp({ webRoot, hasRounds: true, discord: readDiscord(process.env) }));
