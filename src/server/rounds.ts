import type { Server } from '@vyoh/server';

/**
 * Does a round right after the start and then every so often, one at a time. Not in
 * the check of a new version: that would be a second pulse beside the one that is live.
 */
export const rounds = (round: () => Promise<void>, pause: number) => async (app: Server) => {
  if (app.deployment.isCheck) return;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  let isClosing = false;
  let isFailing = false;

  async function next(): Promise<void> {
    try {
      await round();
      if (isFailing) app.log.info('the rounds go on again');
      isFailing = false;
    } catch (error) {
      // The next one makes up for it, and after a minute without any pulse was away.
      // Only the first of a row is in the log.
      if (!isFailing) app.log.error(error, 'a round failed');
      isFailing = true;
    }
    if (isClosing) return;
    timer = setTimeout(() => {
      running = next();
    }, pause);
  }

  app.addHook('onReady', async () => {
    // Not waited for: pulse has to answer, also when its database does not.
    running = next();
  });
  app.addHook('onClose', async () => {
    isClosing = true;
    clearTimeout(timer);
    await running;
  });
};
