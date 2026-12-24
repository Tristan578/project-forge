/**
 * An image that the browser has decoded, as the data URL of a PNG. For formats that the
 * engine does not decode, such as WebP.
 * @param widest In pixels. A wider image is made smaller.
 */
export function imageToPng(image: HTMLImageElement, widest = Infinity): string {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, widest / image.naturalWidth);
  canvas.width = Math.round(image.naturalWidth * scale);
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser cannot convert the image.');
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
}
