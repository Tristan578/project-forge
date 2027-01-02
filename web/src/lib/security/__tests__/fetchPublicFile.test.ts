// @vitest-environment node
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { LookupAddress } from 'node:dns';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

/** What each name resolves to. A list of lists is one answer after the other. */
const names = vi.hoisted(() => ({ table: {} as Record<string, string[][]>, asked: [] as string[] }));
vi.mock('node:dns', () => ({
  lookup: (name: string, _options: unknown, done: (error: Error | null, found: LookupAddress[]) => void) => {
    names.asked.push(name);
    const answers = names.table[name];
    if (!answers) return done(new Error(`ENOTFOUND ${name}`), []);
    const found = answers.length > 1 ? answers.shift()! : answers[0];
    done(null, found.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
  },
}));

/**
 * The real `https.request`, or one that asks for the address as a socket does and then goes to a
 * web server in this test, because no test may depend on the internet.
 */
const net = vi.hoisted(() => ({ real: false, port: 0, connectedTo: [] as string[] }));
vi.mock('node:https', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:https')>();
  const { request: httpRequest } = await vi.importActual<typeof import('node:http')>('node:http');
  type Options = Parameters<typeof actual.request>[1] & { lookup: NonNullable<http.RequestOptions['lookup']> };
  const request = (url: URL, options: Options, done: (response: http.IncomingMessage) => void) => {
    if (net.real) return actual.request(url, options, done);
    const { lookup, agent, ...rest } = options;
    expect(agent).toBe(false);
    return httpRequest({
      ...rest, host: url.hostname, path: `/${url.hostname}${url.pathname}`, port: net.port,
      lookup: (host, how, found) => lookup(host, how, (error, answer, family) => {
        if (error) return found(error, answer, family);
        net.connectedTo.push(...(Array.isArray(answer) ? answer.map(({ address }) => address) : [answer]));
        if (how.all) found(null, [{ address: '127.0.0.1', family: 4 }]);
        else found(null, '127.0.0.1', 4);
      }),
    }, done);
  };
  return { ...actual, default: { ...actual, request }, request };
});

import { fetchPublicFile, isPublicAddress } from '../fetchPublicFile';

const PUBLIC = '93.184.216.34';
const answers = new Map<string, (response: http.ServerResponse) => void>();
const requests: http.IncomingMessage[] = [];
const server = http.createServer((request, response) => {
  requests.push(request);
  for (const [path, answer] of answers) if (path === request.url) return void answer(response);
  response.writeHead(404).end();
});

const png = (response: http.ServerResponse) => response.writeHead(200, { 'content-type': 'image/png' }).end('picture');
const redirect = (location: string) => (response: http.ServerResponse) => response.writeHead(302, { location }).end();
/** The text of the file, or the reason why not. */
const get = async (link: string, options = {}) => {
  const file = await fetchPublicFile(link, { contentTypes: ['image/png'], maxBytes: 1024, timeoutMs: 2000, ...options });
  return file.ok ? file.bytes.toString() : file.error;
};
const REFUSED = /^That link cannot be used/;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  net.port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  net.real = false;
  net.connectedTo.length = 0;
  names.asked.length = 0;
  requests.length = 0;
  names.table = { 'art.example': [[PUBLIC]], 'cdn.example': [[PUBLIC, '2606:2800:220:1::1']] };
  answers.clear();
  answers.set('/art.example/hero.png', png);
  answers.set('/cdn.example/hero.png', png);
});

describe('fetchPublicFile', () => {
  it('reads a public file', async () => {
    expect(await get('https://art.example/hero.png')).toBe('picture');
    // Nothing of the caller goes out with it.
    expect(requests[0].headers.cookie ?? requests[0].headers.authorization).toBeUndefined();
  });

  it.each([
    '127.0.0.1', '10.0.0.5', '172.16.0.1', '172.31.255.254', '192.168.1.1', '169.254.169.254', '100.100.100.200',
    '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1', '::1', '::', '::ffff:127.0.0.1', '::ffff:a9fe:a9fe',
    '64:ff9b::a00:5', 'fe80::1', 'fc00::1', 'fd00:ec2::254', 'ff02::1', '2002:7f00:1::', '2001:0:4136:e378::1', '2001:db8::1',
  ])('refuses %s, by name and as a number', async (address) => {
    expect(isPublicAddress(address)).toBe(false);
    names.table['inside.example'] = [[address]];
    await expect(get('https://inside.example/hero.png')).resolves.toMatch(REFUSED);
    await expect(get(`https://${address.includes(':') ? `[${address}]` : address}/hero.png`)).resolves.toMatch(REFUSED);
    expect(requests).toHaveLength(0);
  });

  it.each(['8.8.8.8', '172.15.0.1', '172.32.0.1', '192.167.0.1', '223.255.255.254', '2606:4700::1111', '2a00:1450::1'])(
    'lets the public %s through', (address) => expect(isPublicAddress(address)).toBe(true),
  );

  it.each([
    'http://art.example/hero.png', 'file:///etc/passwd', 'ftp://art.example/hero.png', 'data:image/png;base64,AA',
    'https://art.example:8443/hero.png', 'https://user:secret@art.example/hero.png', 'https://missing.example/hero.png',
    // Other spellings of 127.0.0.1.
    'https://2130706433/hero.png', 'https://0x7f.1/hero.png', 'https://0177.0.0.1/hero.png', 'https://127.1/hero.png',
    'not a link', '',
  ])('refuses %s', async (link) => {
    await expect(get(link)).resolves.toMatch(REFUSED);
    expect(requests).toHaveLength(0);
  });

  it('refuses a name when only one of its addresses is inside', async () => {
    names.table['mixed.example'] = [[PUBLIC, '10.0.0.5']];
    answers.set('/mixed.example/hero.png', png);
    await expect(get('https://mixed.example/hero.png')).resolves.toMatch(REFUSED);
    expect(requests).toHaveLength(0);
  });

  it('connects to the address that was checked, also when the name changes right after', async () => {
    names.table['rebind.example'] = [[PUBLIC], ['127.0.0.1']];
    answers.set('/rebind.example/hero.png', png);
    await get('https://rebind.example/hero.png');
    expect(names.asked).toEqual(['rebind.example']);
    expect(net.connectedTo).toEqual([PUBLIC]);
  });

  it('is asked by the real https client, before it connects', async () => {
    net.real = true;
    names.table['inside.example'] = [['127.0.0.1']];
    await expect(get('https://inside.example/hero.png')).resolves.toMatch(REFUSED);
    expect(names.asked).toEqual(['inside.example']);
  });

  it('follows a redirect to a public file', async () => {
    answers.set('/art.example/old', redirect('https://cdn.example/hero.png'));
    expect(await get('https://art.example/old')).toBe('picture');
    answers.set('/art.example/near', redirect('/hero.png'));
    expect(await get('https://art.example/near')).toBe('picture');
  });

  it.each([
    'https://169.254.169.254/latest/meta-data/', 'https://inside.example/hero.png', 'http://art.example/hero.png',
    'https://art.example:22/', 'file:///etc/passwd',
  ])('refuses a redirect to %s', async (location) => {
    names.table['inside.example'] = [['10.0.0.5']];
    answers.set('/art.example/old', redirect(location));
    await expect(get('https://art.example/old')).resolves.toMatch(REFUSED);
    expect(requests).toHaveLength(1);
  });

  it('checks a name again after a redirect to it', async () => {
    names.table['turn.example'] = [[PUBLIC], ['127.0.0.1']];
    answers.set('/turn.example/hero.png', redirect('https://turn.example/again'));
    await expect(get('https://turn.example/hero.png')).resolves.toMatch(REFUSED);
    expect(requests).toHaveLength(1);
  });

  it('gives up on redirects without end', async () => {
    answers.set('/art.example/loop', redirect('/loop'));
    await expect(get('https://art.example/loop')).resolves.toMatch(REFUSED);
    expect(requests).toHaveLength(4);
  });

  it('stops at the size limit, whether the server states the size or not', async () => {
    answers.set('/art.example/stated', (response) =>
      response.writeHead(200, { 'content-type': 'image/png', 'content-length': 5000 }).flushHeaders());
    answers.set('/art.example/endless', (response) => {
      response.writeHead(200, { 'content-type': 'image/png' });
      const more = setInterval(() => response.write(Buffer.alloc(600)), 1);
      response.on('close', () => clearInterval(more));
    });
    for (const name of ['stated', 'endless']) await expect(get(`https://art.example/${name}`)).resolves.toMatch(/too large/);
  });

  it('stops at the time limit, before and in the middle of an answer', async () => {
    answers.set('/art.example/silent', () => {});
    answers.set('/art.example/slow', (response) => {
      response.writeHead(200, { 'content-type': 'image/png' });
      response.write('p');
    });
    for (const name of ['silent', 'slow']) {
      await expect(get(`https://art.example/${name}`, { timeoutMs: 100 })).resolves.toMatch(/took too long/);
    }
  });

  it('takes only the kinds of file that were asked for, not packed', async () => {
    answers.set('/art.example/page', (response) => response.writeHead(200, { 'content-type': 'text/html' }).end('<html>'));
    await expect(get('https://art.example/page')).resolves.toMatch(/right kind/);
    answers.set('/art.example/packed', (response) =>
      response.writeHead(200, { 'content-type': 'image/png', 'content-encoding': 'gzip' }).end('x'));
    await expect(get('https://art.example/packed')).resolves.toMatch(REFUSED);
    await expect(get('https://art.example/none')).resolves.toMatch(REFUSED);
  });

  it('says the same about every refused address, and names no address', async () => {
    names.table['inside.example'] = [['10.0.0.5']];
    const texts = await Promise.all(['https://inside.example/', 'https://missing.example/', 'https://10.0.0.5/'].map((link) => get(link)));
    expect(new Set(texts).size).toBe(1);
  });
});
