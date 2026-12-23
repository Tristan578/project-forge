/** A file that may not be stored. The message is ours, and is shown to the person. */
export class AssetRefusedError extends Error {
  /** @param code The name of the rule, as in `engine/src/core/gltf_cases.json`. */
  constructor(message: string, readonly code: string = 'other') {
    super(message);
  }
}

/** @param text As the engine words it: without a capital or a full stop. */
export function refuse(code: string, text: string): never {
  throw new AssetRefusedError(`${text[0].toUpperCase()}${text.slice(1)}.`, code);
}
