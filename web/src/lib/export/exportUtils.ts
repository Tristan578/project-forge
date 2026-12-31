/**
 * Shared utilities for the export pipeline.
 * Centralises HTML/script/CSS sanitisation used by gameTemplate, loadingScreen and zipExporter.
 */

/**
 * Escape HTML special characters to prevent XSS.
 * Replaces &, <, >, ", ' with HTML entities.
 */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * Escape content destined for inline <script> blocks.
 * Prevents </script> from terminating the script tag early
 * and <!-- from being interpreted as an HTML comment inside script.
 */
export function escapeScriptContent(content: string): string {
  return content
    .replace(/<\/script/gi, '<\\/script')
    .replace(/<!--/g, '\\x3C!--');
}

/**
 * Validate a CSS color value. Returns the validated color or '#000000' as fallback.
 * Accepts: hex (#rgb, #rgba, #rrggbb, #rrggbbaa), rgb(), rgba(), hsl(), hsla().
 */
export function validateCssColor(color: string): string {
  const HEX_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
  const RGB_RE = /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(\s*,\s*[\d.]+)?\s*\)$/;
  const HSL_RE = /^hsla?\(\s*\d{1,3}\s*,\s*\d{1,3}%\s*,\s*\d{1,3}%(\s*,\s*[\d.]+)?\s*\)$/;
  if (HEX_RE.test(color) || RGB_RE.test(color) || HSL_RE.test(color)) return color;
  return '#000000';
}

/** The words for the part of an export that takes long. */
export const engineStep = (index: number, count: number): string => `Adding the engine, part ${index + 1} of ${count}`;

export const NO_ENGINE = 'Failed to fetch WASM engine files, so nothing was exported. Check your connection and try again.';

/**
 * The two files of one engine build: the small runtime build, or else the editor's. Never one
 * file of each, because the JS of a build cannot load the WASM of another.
 * @returns `null` when neither build is complete.
 */
export async function fetchEnginePair(variant: string, signal?: AbortSignal): Promise<{ js: Response; wasm: Response } | null> {
  const init: RequestInit = { ...(signal !== undefined ? { signal } : {}) };
  for (const build of [`/engine-pkg-${variant}-runtime/`, `/engine-pkg-${variant}/`]) {
    const js = await fetch(build + 'forge_engine.js', init);
    if (!js.ok) continue;
    const wasm = await fetch(build + 'forge_engine_bg.wasm', init);
    if (wasm.ok) return { js, wasm };
  }
  return null;
}

/** Pack bytes with the browser's own compression. The engine becomes about a seventh of its size (#10676). */
export async function pack(bytes: BodyInit, format: 'gzip' | 'deflate-raw'): Promise<ArrayBuffer> {
  return new Response(new Response(bytes).body!.pipeThrough(new CompressionStream(format))).arrayBuffer();
}

/**
 * The policy of an exported page, as a tag for its head. The script worker starts from a `blob:`
 * address and gets the policy of the page, which keeps what the worker cannot take away itself,
 * such as `import()` and fonts, from reaching other websites.
 * @param hasFiles Whether the game has files beside the page. Then it may load those, and no others.
 */
export function contentPolicyTag(hasFiles: boolean): string {
  const own = hasFiles ? "'self' " : '';
  const policy = [
    "default-src 'none'",
    `script-src ${own}'unsafe-inline' 'unsafe-eval' blob:`,
    "style-src 'unsafe-inline'",
    ...['img-src', 'font-src', 'media-src', 'connect-src'].map((kind) => `${kind} ${own}data: blob:`),
    `worker-src ${own}blob:`,
    ...(hasFiles ? ["manifest-src 'self'"] : []),
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  return `<meta http-equiv="Content-Security-Policy" content="${policy}">`;
}
