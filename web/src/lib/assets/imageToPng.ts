/**
 * An image that the browser has decoded, as the data URL of a PNG. For formats that the
 * engine does not decode, such as WebP.
 */
export function imageToPng(image: HTMLImageElement): string {
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser cannot convert the image.');
  context.drawImage(image, 0, 0);
  return canvas.toDataURL('image/png');
}
