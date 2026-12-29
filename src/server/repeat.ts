import type { Server } from '@vyoh/server';

type Work = {
  /** What the log calls it. */
  name: string;
  /** With more than one thing to do, it stops between two when the server does. */
  do: (stop: AbortSignal) => Promise<void>;
  pause: number;
  /** Whether the pause counts from the start of the work, and not from its end. */
  isSteady?: boolean;
  /**
   * Whether it calls others. Not where the secrets are examples: that is a laptop or the
   * pipeline, and those have nothing to tell or to ask.
   */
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
    const began = performance.now();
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
    const passed = work.isSteady ? performance.now() - began : 0;
    timer = setTimeout(
      () => {
        running = next();
      },
      Math.max(0, work.pause - passed),
    );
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
