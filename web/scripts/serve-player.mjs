/**
 * Serve the player on this machine with the handler that production uses.
 *
 *     node scripts/serve-player.mjs            # from web/: builds "dev", then http://localhost:4100
 *
 * Then start the site with PLAYER_ORIGIN=http://localhost:4100 and
 * NEXT_PUBLIC_PLAYER_BUILD=dev, and open it on http://127.0.0.1:3000. Each game runs on a
 * name under `localhost`, which browsers send to this machine. Two names are two sites. Two
 * ports of one name are not: they share cookies.
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import worker from '../../infra/player-host/worker.js';
import playerBuild from './build-player.cjs';

const WEB_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** A bucket that reads the first of `directories` that has the file. The handler has already checked the key. */
const bucketOf = (directories) => ({
  async get(key) {
    for (const directory of directories) {
      try {
        return { body: await readFile(path.join(directory, key)) };
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    return null;
  },
});

/**
 * @param {{ directories: string[], siteOrigins: string, engineOrigin?: string, port?: number,
 *   alter?: (pathname: string, headers: Headers) => void | Promise<void> }} options `alter` changes the
 *   headers of an answer, or holds it back, so that a test can show what happens then.
 * @returns {Promise<{ base: string, close(): Promise<void> }>}
 */
export async function servePlayer({ directories, siteOrigins, engineOrigin = '', port = 0, alter }) {
  const env = { PLAYER_DOMAIN: 'localhost', PLAYER_BUCKET: bucketOf(directories), SITE_ORIGINS: siteOrigins, ENGINE_ORIGIN: engineOrigin };
  const server = createServer(async (request, response) => {
    try {
      const answer = await worker.fetch(new Request(`http://${request.headers.host}${request.url}`, { method: request.method }), env);
      const headers = new Headers(answer.headers);
      await alter?.(request.url, headers);
      response.writeHead(answer.status, Object.fromEntries(headers));
      response.end(Buffer.from(await answer.arrayBuffer()));
    } catch (error) {
      console.error(error);
      response.writeHead(500).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return {
    base: `http://localhost:${server.address().port}`,
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await playerBuild.buildPlayer('dev');
  const cdn = process.env.NEXT_PUBLIC_ENGINE_CDN_URL;
  const { base } = await servePlayer({
    directories: [playerBuild.OUTPUT, path.join(WEB_ROOT, 'public')],
    siteOrigins: process.env.SITE_ORIGINS ?? 'http://127.0.0.1:3000',
    engineOrigin: cdn ? new URL(cdn).origin : '',
    port: Number(process.env.PORT ?? 4100),
  });
  console.log(`Player on ${base}`);
}
