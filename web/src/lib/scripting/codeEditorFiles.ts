/**
 * Where the code editor's own files are served from (#10687).
 *
 * `@monaco-editor/react` fetches Monaco from cdn.jsdelivr.net unless told otherwise, and the
 * page's Content-Security-Policy refuses that host. `next.config.ts` copies the files of the
 * installed `monaco-editor` package to `public/` instead, so they come from our own site.
 *
 * No imports: `next.config.ts` loads this file outside the `@/` path mapping.
 */

/** Must equal the installed `monaco-editor`; a test pins it. The address carries it, so it can be cached for good. */
export const CODE_EDITOR_VERSION = '0.55.1';

/** First path segment, also excluded from the proxy (`src/proxy.ts`). */
export const CODE_EDITOR_ROOT = 'monaco';

/** What Monaco's loader calls `vs`. */
export const CODE_EDITOR_PATH = `/${CODE_EDITOR_ROOT}/${CODE_EDITOR_VERSION}/vs`;
