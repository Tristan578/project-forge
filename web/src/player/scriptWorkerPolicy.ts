/**
 * The policy that has to come with the script worker's file. `SCRIPT_WORKER_POLICY` in
 * `infra/player-host/worker.js` sends it, and a test compares the two. A host with any other
 * policy, also a stricter one, stops the scripts of every player that was built before it.
 */
export const REQUIRED_WORKER_POLICY =
  "default-src 'none'; script-src 'unsafe-eval'; connect-src 'none'; worker-src 'none'; frame-ancestors 'none'";
