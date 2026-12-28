import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

type Sent = { content: string; allowed_mentions: { parse: string[]; users?: string[] } };
type Answer = { status: number; body?: object; headers?: Record<string, string> };

export const OWNER = '123456789012345678';
const PATH = '/api/v10/webhooks/1/secret-token';

/**
 * A stand-in for Discord, with one channel. It answers as the documentation of Discord
 * says, and as the trial of step 6 showed.
 */
export async function startDiscord() {
  let ids = 0;
  let channel = new Map<string, string>();
  let notified: string[] = [];
  let requests: string[] = [];
  /** What it answers in the place of its own answer. "hangs" is never. */
  let trouble: ((request: { method: string; content: string }) => Answer | 'hangs' | undefined)[] =
    [];

  /** Who Discord would notify: what stands in the text, and is allowed as well. */
  function notifies({ content, allowed_mentions: { parse, users = [] } }: Sent): string[] {
    const named = [...content.matchAll(/<@!?(\d+)>/g)].map(([, id = '']) => id);
    const everyone = /@(?:everyone|here)/.test(content) && parse.includes('everyone');
    return [
      ...named.filter((id) => users.includes(id) || parse.includes('users')),
      ...(everyone ? ['everyone'] : []),
    ];
  }

  function answer(method: string, path: string, sent: Sent): Answer {
    if (!path.startsWith(PATH)) return { status: 404, body: { code: 10015 } };
    if (method === 'GET') return { status: 200, body: { id: '1' } };
    if (method !== 'DELETE' && (sent.content === '' || [...sent.content].length > 2_000)) {
      return { status: 400, body: { code: 50035 } };
    }
    if (method === 'POST') {
      ids += 1;
      const id = `${ids}`;
      channel.set(id, sent.content);
      if (notifies(sent).length > 0) notified.push(sent.content);
      return { status: 200, body: { id } };
    }
    const id = path.split('/messages/')[1] ?? '';
    if (!channel.has(id)) return { status: 404, body: { code: 10008 } };
    if (method === 'DELETE') {
      channel.delete(id);
      return { status: 204 };
    }
    channel.set(id, sent.content);
    return { status: 200, body: { id } };
  }

  async function take(request: IncomingMessage, response: ServerResponse) {
    let text = '';
    for await (const part of request) text += part;
    const { method = '', url = '' } = request;
    requests.push(method);
    const sent = text === '' ? { content: '', allowed_mentions: { parse: [] } } : JSON.parse(text);
    const [first] = trouble.map((one) => one({ method, content: sent.content })).filter(Boolean);
    if (first === 'hangs') return;
    const { status, body, headers = {} } = first ?? answer(method, url, sent);
    response.writeHead(status, { 'content-type': 'application/json', ...headers });
    response.end(body && JSON.stringify(body));
  }

  const server = createServer((request, response) => void take(request, response));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    address: `http://127.0.0.1:${port}${PATH}`,
    /** What the channel shows now, without the mention, the oldest first. */
    shows: () => [...channel.values()].map((text) => text.replace(`<@${OWNER}> `, '')),
    /** Exactly as it was sent. */
    raw: () => [...channel.values()],
    /** The first line of every message that notified someone. */
    notified: () => notified.map((text) => text.split('\n')[0]?.replace(`<@${OWNER}> `, '')),
    /** Every request until now, such as "POST". */
    requests: () => requests,
    /** Someone removes everything by hand. */
    clear: () => channel.clear(),
    fail: (...some: typeof trouble) => {
      trouble = some;
    },
    works: () => {
      trouble = [];
    },
    reset() {
      channel = new Map();
      notified = [];
      requests = [];
      trouble = [];
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}
