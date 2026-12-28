import { join } from 'node:path';
import { start } from '@vyoh/server';
import { buildApp } from './app.ts';

const webRoot = join(import.meta.dirname, '../../dist/web');
await start(buildApp({ webRoot, hasRounds: true }));
