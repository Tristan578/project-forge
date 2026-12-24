/** Copy a link. @returns What to tell the person. */
export async function copyText(text: string): Promise<string> {
  try {
    await navigator.clipboard.writeText(text);
    return 'The link is copied.';
  } catch {
    return 'The browser did not allow copying. Select the link and copy it.';
  }
}
