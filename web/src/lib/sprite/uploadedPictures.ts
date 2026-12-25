/**
 * The pictures that were uploaded or drawn since the page was opened, for their previews. The
 * engine has the pictures, and the page only knows their names.
 */

/** Characters of all pictures that are kept. The oldest goes first. */
const MAX_KEPT = 20_000_000;

/** Sent to the engine, by name. It answers with the asset id that it made. */
const sent = new Map<string, string[]>();
const pictures = new Map<string, string>();

export function keepSentPicture(name: string, dataUrl: string): void {
  if (dataUrl.length > MAX_KEPT || !dataUrl.startsWith('data:image/')) return;
  sent.set(name, [...(sent.get(name) ?? []), dataUrl]);
}

/** The engine refused the picture that was sent last under this name. */
export function dropSentPicture(name: string): void {
  sent.get(name)?.pop();
}

/** The engine has taken the picture. It answers in the order in which it was asked. */
export function nameSentPicture(name: string, assetId: string): void {
  const dataUrl = sent.get(name)?.shift();
  if (dataUrl === undefined) return;
  pictures.set(assetId, dataUrl);
  let size = [...pictures.values()].reduce((sum, picture) => sum + picture.length, 0);
  for (const [id, picture] of pictures) {
    if (size <= MAX_KEPT) break;
    pictures.delete(id);
    size -= picture.length;
  }
}

export const uploadedPicture = (assetId: string): string | undefined => pictures.get(assetId);
