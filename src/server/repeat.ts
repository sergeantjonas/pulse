import type { Server } from '@vyoh/server';

type Work = {
  /** What the log calls it. */
  name: string;
  /** With more than one thing to do, it stops between two when the server does. */
  do: (stop: AbortSignal) => Promise<void>;
  pause: number;
  /** Whether it calls others, which can only fail with the example of a secret. */
  needsSecrets?: boolean;
};

/**
 * Does something right after the start and then every so often, one at a time. Not in
 * the check of a new version: that would be a second pulse beside the one that is live.
 */
export const repeat = (work: Work) => async (app: Server) => {
  if (app.deployment.isCheck) return;
  if (work.needsSecrets && app.deployment.hasExampleSecrets) return;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  const closing = new AbortController();
  let isFailing = false;

  async function next(): Promise<void> {
    try {
      await work.do(closing.signal);
      if (isFailing) app.log.info(`${work.name} works again`);
      isFailing = false;
    } catch (error) {
      // The next time makes up for it. Only the first of a row is in the log.
      if (!isFailing) app.log.error(error, `${work.name} failed`);
      isFailing = true;
    }
    if (closing.signal.aborted) return;
    timer = setTimeout(() => {
      running = next();
    }, work.pause);
  }

  app.addHook('onReady', async () => {
    // Not waited for: pulse has to answer, also when its database does not.
    running = next();
  });
  app.addHook('onClose', async () => {
    closing.abort();
    clearTimeout(timer);
    await running;
  });
};
