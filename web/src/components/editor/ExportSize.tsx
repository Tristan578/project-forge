'use client';

import { useEffect, useState } from 'react';
import type { ExportFormat } from '@/lib/export/presets';

/** What the engine adds to an exported game, packed, or null when the engine does not say. */
async function readEngineSize(): Promise<number | null> {
  let bytes = 0;
  for (const variant of ['webgl2', 'webgpu']) {
    // As the exporters do: the runtime engine, or the editor's where there is none.
    let response = await fetch(`/engine-pkg-${variant}-runtime/wasm-manifest.json`);
    if (!response.ok) response = await fetch(`/engine-pkg-${variant}/wasm-manifest.json`);
    if (!response.ok) continue;
    bytes += Number((await response.json() as { wasmGzipBytes?: number }).wasmGzipBytes);
  }
  return bytes > 0 ? bytes : null;
}

/** How large the exported file will be (#10676). */
export function ExportSize({ mode }: { mode: ExportFormat }) {
  const [bytes, setBytes] = useState<number | null>(null);
  useEffect(() => { readEngineSize().then(setBytes, () => setBytes(null)); }, []);
  if (bytes === null) return null;
  // A single file holds the engine as text, which takes four characters for three bytes.
  const megabytes = Math.ceil((mode === 'single-html' ? bytes * 4 / 3 : bytes) / 1_000_000);
  return <p className="text-xs text-zinc-400">The file will have about {megabytes} MB, plus the images of your game.</p>;
}
