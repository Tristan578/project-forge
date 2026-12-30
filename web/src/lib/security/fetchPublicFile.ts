import 'server-only';
import { lookup } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { IncomingMessage } from 'node:http';
import type { LookupFunction } from 'node:net';

/**
 * Fetch a file from an address that a user typed (#10274), without letting them use the server to
 * reach what only the server can: itself, its network, and the metadata service of its host (SSRF).
 *
 * - Only `https`, on its own port, and without a user name in the address.
 * - The address is checked where the connection is made: `lookup` below gives the socket the very
 *   addresses that passed. Resolving first and connecting later would leave a gap in which the
 *   name can point somewhere else (DNS rebinding).
 * - Every redirect starts again at the first check.
 * - Every refusal reads the same, so the answer does not tell which names exist inside.
 */

const MAX_REDIRECTS = 3;

/** Refused or unusable, with a text for the user. */
class PublicFileError extends Error {}

export type PublicFile = { ok: true; bytes: Buffer } | { ok: false; error: string };

const refused = () => new PublicFileError('That link cannot be used. Give a public https link that opens without a login.');

/** Everything but the public part of IPv4. https://www.iana.org/assignments/iana-ipv4-special-registry */
const IPV4_REFUSED = new BlockList();
for (const range of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12',
  '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15',
  '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3',
]) {
  const [net, bits] = range.split('/');
  IPV4_REFUSED.addSubnet(net, Number(bits), 'ipv4');
}

/** IPv6 the other way round: only global unicast is let through. Loopback, link-local, unique local
 *  and the forms that hold an IPv4 address (`::ffff:`, `64:ff9b::`) lie outside of it. */
const IPV6_GLOBAL = new BlockList();
IPV6_GLOBAL.addSubnet('2000::', 3, 'ipv6');
/** Inside it: protocol assignments with Teredo, documentation, and 6to4, which holds an IPv4 address. */
const IPV6_REFUSED = new BlockList();
IPV6_REFUSED.addSubnet('2001::', 23, 'ipv6');
IPV6_REFUSED.addSubnet('2001:db8::', 32, 'ipv6');
IPV6_REFUSED.addSubnet('2002::', 16, 'ipv6');
IPV6_REFUSED.addSubnet('3fff::', 20, 'ipv6');

/** Whether an IP address is on the public internet. */
export function isPublicAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4: return !IPV4_REFUSED.check(address, 'ipv4');
    case 6: return IPV6_GLOBAL.check(address, 'ipv6') && !IPV6_REFUSED.check(address, 'ipv6');
    default: return false;
  }
}

/** `dns.lookup` for the socket. One address that is not public refuses the name. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error || addresses.length === 0 || !addresses.every(({ address }) => isPublicAddress(address))) {
      callback(refused(), '');
    } else if (options.all) {
      callback(null, addresses);
    } else {
      callback(null, addresses[0].address, addresses[0].family);
    }
  });
};

function open(url: URL, signal: AbortSignal): Promise<IncomingMessage> {
  // A socket does not look up a host that is an IP address already.
  const literal = url.hostname.replace(/^\[|\]$/g, '');
  if (
    url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== ''
    || (isIP(literal) !== 0 && !isPublicAddress(literal))
  ) {
    return Promise.reject(refused());
  }
  return new Promise((resolve, reject) => {
    request(url, {
      signal,
      lookup: publicLookup,
      // A connection of its own: a shared one could have been opened without the check.
      agent: false,
      headers: { accept: '*/*', 'accept-encoding': 'identity' },
    }, resolve).on('error', reject).end();
  });
}

async function read(response: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const tooLarge = () => new PublicFileError(`The file behind the link is too large. The limit is ${maxBytes / 1024 / 1024} MiB.`);
  if (Number(response.headers['content-length']) > maxBytes) throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxBytes) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * The bytes behind a public https link, at most `maxBytes` of them, within `timeoutMs` for
 * everything together. Otherwise a reason for the user, which says nothing about the server.
 */
export async function fetchPublicFile(
  link: string,
  { contentTypes, maxBytes, timeoutMs }: { contentTypes: readonly string[]; maxBytes: number; timeoutMs: number },
): Promise<PublicFile> {
  const signal = AbortSignal.timeout(timeoutMs);
  let response: IncomingMessage | undefined;
  try {
    let url = new URL(link);
    for (let redirects = 0; ; redirects += 1) {
      response = await open(url, signal);
      const status = response.statusCode ?? 0;
      if (status < 300 || status > 399) break;
      const { location } = response.headers;
      if (!location || redirects === MAX_REDIRECTS) throw refused();
      response.destroy();
      url = new URL(location, url);
    }
    if (response.statusCode !== 200 || response.headers['content-encoding']) throw refused();
    const type = response.headers['content-type']?.split(';')[0].trim().toLowerCase() ?? '';
    if (!contentTypes.includes(type)) {
      throw new PublicFileError(`The link does not open a file of the right kind (${contentTypes.join(', ')}).`);
    }
    return { ok: true, bytes: await read(response, maxBytes) };
  } catch (error) {
    if (error instanceof PublicFileError) return { ok: false, error: error.message };
    return { ok: false, error: signal.aborted ? 'The link took too long to answer.' : refused().message };
  } finally {
    response?.destroy();
  }
}
