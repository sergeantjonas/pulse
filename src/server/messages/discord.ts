import { MINUTE, SECOND } from '../rules/time.ts';

export type Answer =
  /** The id is that of the message, and only needed for a new one. */
  | { kind: 'taken'; id?: string }
  /** That message is no longer there. */
  | { kind: 'missing' }
  /** Something is wrong with this one, so the others can go on. */
  | { kind: 'refused'; reason: string }
  /** Nothing can go now. */
  | { kind: 'away'; reason: string; retryAfter?: number };

/** One channel at Discord. */
export type Channel = {
  post: (text: string, hasMention: boolean) => Promise<Answer>;
  /** Mentions nobody. */
  change: (id: string, text: string) => Promise<Answer>;
  remove: (id: string) => Promise<Answer>;
  /** Asks whether the address works, and sends nothing. */
  look: () => Promise<Answer>;
};

export type Discord = {
  /** Of the webhook. Whoever has it can write in the channel, so it is in no log. */
  address: string;
  /** What Discord calls the one to mention. */
  owner: string;
};

const WEBHOOK =
  /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/(\d+)\/([\w-]+)$/;

/** Stops the start when one is wrong. A new version with it is then not live. */
export function readDiscord(env: NodeJS.ProcessEnv): Discord {
  const [, id, token] = WEBHOOK.exec(env.DISCORD_MUST_ACT?.trim() ?? '') ?? [];
  if (!id) throw new Error('DISCORD_MUST_ACT is not the address of a webhook at Discord.');
  const owner = env.DISCORD_OWNER?.trim() ?? '';
  if (!/^\d{17,20}$/.test(owner)) throw new Error('DISCORD_OWNER is not the id of a user.');
  return { address: `https://discord.com/api/v10/webhooks/${id}/${token}`, owner };
}

/** Less than a server that stops waits for it, so a deploy does not cut one off. */
const PATIENCE = 5 * SECOND;
/** After an answer that a new try does not change. Discord blocks who goes on too often. */
const LONG_WAIT = 5 * MINUTE;

const UNKNOWN_MESSAGE = 10_008;
/** Too many changes of a message that is more than an hour old. The others can go on. */
const TOO_MANY_CHANGES = 30_046;
/** Nothing can go: no such webhook, a wrong token, and blocked before it came to Discord. */
const ABOUT_ALL: unknown[] = [10_015, 50_027, 40_333, undefined];
/** Discord shows no preview of a link. */
const SUPPRESS_EMBEDS = 1 << 2;

export function openChannel({ address, owner }: Discord, patience = PATIENCE): Channel {
  async function ask(method: string, path: string, body?: object): Promise<Answer> {
    let response: Response;
    let answer: { id?: unknown; code?: unknown; retry_after?: unknown };
    try {
      response = await fetch(`${address}${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          'user-agent': 'DiscordBot (https://pulse.vyoh.gg, 1)',
        },
        body: body === undefined ? null : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(patience),
      });
      const text = await response.text();
      answer = parse(text);
    } catch (error) {
      return { kind: 'away', reason: reasonOf(error) };
    }
    const { status, ok, headers } = response;
    const reason = `status ${status}, code ${answer.code ?? 'none'}`;
    if (ok) {
      return typeof answer.id === 'string' ? { kind: 'taken', id: answer.id } : { kind: 'taken' };
    }
    if (answer.code === UNKNOWN_MESSAGE) return { kind: 'missing' };
    if (status === 429 && answer.code !== TOO_MANY_CHANGES) {
      const seconds = Number(answer.retry_after ?? headers.get('retry-after'));
      return { kind: 'away', reason, ...(seconds > 0 && { retryAfter: seconds * SECOND }) };
    }
    if (status >= 500) return { kind: 'away', reason };
    // Only a 400 is about what was sent, also without a code.
    if (status !== 400 && (status === 401 || ABOUT_ALL.includes(answer.code))) {
      return { kind: 'away', reason, retryAfter: LONG_WAIT };
    }
    return { kind: 'refused', reason };
  }

  const bodyOf = (content: string, users: string[]) => ({
    content,
    // Whatever the text holds, Discord notifies nobody else.
    allowed_mentions: { parse: [], users },
    flags: SUPPRESS_EMBEDS,
  });

  return {
    post: async (text, hasMention) => {
      const body = hasMention ? bodyOf(`<@${owner}> ${text}`, [owner]) : bodyOf(text, []);
      const answer = await ask('POST', '?wait=true', body);
      // Something between pulse and Discord can answer in its name.
      if (answer.kind !== 'taken' || answer.id) return answer;
      return { kind: 'away', reason: 'no id in the answer', retryAfter: LONG_WAIT };
    },
    change: (id, text) => ask('PATCH', `/messages/${id}`, bodyOf(text, [])),
    remove: (id) => ask('DELETE', `/messages/${id}`),
    look: () => ask('GET', ''),
  };
}

function parse(text: string): object {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null ? value : {};
  } catch {
    return {};
  }
}

/** Without the address: only what kind of error it was. */
function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown';
  const { cause } = error;
  const code = cause instanceof Error && 'code' in cause ? cause.code : undefined;
  return typeof code === 'string' ? code : error.name;
}
