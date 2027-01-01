/**
 * Turn off V8's garbage collection of WebAssembly CODE for the test runs (#10664).
 *
 * The database tests boot PGlite, which is WebAssembly. In Node 24, V8 can free
 * the same import wrapper twice when one thread tiers it up while another is
 * collecting it, and then the whole process aborts, with every test green:
 *   - `Check failed: jit_page.has_value()` (exit 133)
 *   - `Check failed: jit_page_->allocations_.erase(addr) == 1` (exit 132)
 *   - `Mutex corrupt: waiting writer with no waiters` (exit 134)
 * The native stacks of both crashes in #10664, resolved against the symbols of
 * the official 24.24.0 binary, run through `Runtime_TierUpWasmToJSWrapper` and
 * `WasmImportWrapperCache::Free`, which is nodejs/node#66366. V8 fixed it in
 * 9b8ca54d5a. No 24.x release has that commit (checked up to 24.24.0), and the
 * backport, nodejs/node#66376, was closed without a merge.
 *
 * The flag only stops V8 from dropping unused machine code early. A module that
 * nobody uses any more is still freed.
 *
 * REMOVE this file once `.node-version` resolves to a Node whose V8 carries the
 * fix (26 does).
 */
import { setFlagsFromString } from 'node:v8';

/** For a pool of child processes: each has its own V8, so pass it in `execArgv`. */
export const NO_WASM_CODE_GC = '--no-wasm-code-gc';

/**
 * For a pool of threads. V8 flags belong to the process, and Node refuses them
 * in a worker thread's `execArgv`, so set the flag in the process that starts
 * the threads. Vitest loads its config there, before the first thread.
 */
export function disableWasmCodeGcInThisProcess(): void {
  setFlagsFromString(NO_WASM_CODE_GC);
}
