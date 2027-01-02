/**
 * Signs people in for the engine journeys, without a Clerk account and without a way around the
 * app's own sign-in check (#10653).
 *
 * The app verifies a session token with the public keys that Clerk's API gives it. This server
 * stands in for that API (`CLERK_API_URL`, in `playwright.journeys.config.ts`): it makes a key pair
 * when it starts, hands out the public half, and signs tokens for the tests with the other half.
 * Everything in the app is as in production, and only a server that is started with this address
 * accepts these tokens.
 */
import { createServer } from 'node:http';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';

const KEY_ID = 'ins_journeys';
// How Clerk marks the token of a session. The app refuses other kinds, such as those of machines.
const SESSION_TOKEN = 'cl_B7d4PD111AAA';
const PORT = Number(process.env.CLERK_STAND_IN_PORT);
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function tokenFor(userId, origin) {
  const now = Math.floor(Date.now() / 1000);
  const text = `${encode({ alg: 'RS256', kid: KEY_ID, typ: 'JWT', cat: SESSION_TOKEN })}.${encode({
    azp: origin, iss: 'https://clerk.journeys.test', sub: userId, sid: `sess_${randomUUID().replaceAll('-', '')}`,
    iat: now - 5, nbf: now - 5, exp: now + 3600, v: 2,
  })}`;
  return `${text}.${sign('RSA-SHA256', Buffer.from(text), privateKey).toString('base64url')}`;
}

createServer((request, response) => {
  const { pathname, searchParams } = new URL(request.url ?? '/', 'http://localhost');
  const answer = (status, body) => {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
  };
  if (pathname === '/v1/jwks') {
    answer(200, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: KEY_ID, use: 'sig', alg: 'RS256' }] });
  } else if (pathname === '/token') {
    answer(200, { token: tokenFor(searchParams.get('user'), searchParams.get('origin')) });
  } else {
    answer(404, { errors: [{ code: 'not_in_the_stand_in', message: pathname }] });
  }
}).listen(PORT, '127.0.0.1');
