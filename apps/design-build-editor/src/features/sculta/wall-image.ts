export const WALL_IMAGE_ACCEPT = [
  'image/jpeg,.jpg,.jpeg,.jfif,.jpe,.pjpeg,.pjp',
  'image/png,.png,.apng,image/webp,.webp,image/avif,.avif',
  'image/svg+xml,.svg,image/gif,.gif,image/bmp,.bmp',
  'image/heic,.heic,image/heif,.heif,image/tiff,.tif,.tiff',
].join(',');

// Only accept simple, self-contained vector drawings. No markup enters the
// page DOM. The browser loads the drawing as an isolated image, then we
// retain only its raster pixels. Reject ambiguous CSS and XML escapes.
function checkDrawing(xml: string) {
  const unsafe = new Error('Use a self-contained SVG drawing or export it as PNG.');
  if (/<!DOCTYPE|<!ENTITY|<\?(?!xml\s)|\\|\/\*|&#/i.test(xml)) throw unsafe;
  const root = new DOMParser().parseFromString(xml, 'image/svg+xml').documentElement;
  if (root.localName !== 'svg') throw unsafe;
  const allowed =
    /^(svg|g|defs|path|rect|circle|ellipse|line|polyline|polygon|text|tspan|title|desc|clipPath|mask|linearGradient|radialGradient|stop|pattern)$/;
  for (const node of [root, ...Array.from(root.querySelectorAll('*'))]) {
    if (node.namespaceURI !== 'http://www.w3.org/2000/svg' || !allowed.test(node.localName)) throw unsafe;
    for (const attr of Array.from(node.attributes)) {
      if (
        /^(on|href$|src$|base$)/i.test(attr.localName) ||
        /url\s*\(|@/i.test(attr.value.replace(/url\(#[\w.-]+\)/gi, ''))
      )
        throw unsafe;
    }
  }
  return new XMLSerializer().serializeToString(root);
}

// OS pickers and drag/drop can return empty or misleading MIME types.
// Check signature or validate SVG and let the browser validate the stream.
export async function wallImageType(file: Blob) {
  if (!file.size) throw new Error('The image file is empty.');
  if (file.size > 25 * 1024 * 1024) throw new Error('Choose an image up to 25 MB.');
  const bytes = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  const header = String.fromCharCode(...bytes);
  if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (/^GIF8[79]a/.test(header)) return 'image/gif';
  if (header.startsWith('BM')) return 'image/bmp';
  if (/^(II\x2a\x00|MM\x00\x2a)/.test(header)) return 'image/tiff';
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') return 'image/webp';
  if (header.slice(4, 8) === 'ftyp') {
    const brands = header.slice(8, 12) + header.slice(16);
    if (/avif|avis/.test(brands)) return 'image/avif';
    if (/heic|heix|hevc|hevx/.test(brands)) return 'image/heic';
    if (/mif1|msf1/.test(brands)) return 'image/heif';
  }
  if (/^\s*</.test(new TextDecoder().decode(bytes))) {
    if (file.size > 2 * 1024 * 1024) throw new Error('Export large SVG drawings as PNG or JPEG.');
    return 'image/svg+xml';
  }
  throw new Error('Unsupported image format. Try JPEG, PNG, WebP, AVIF, GIF or BMP.');
}

export async function resizeReferenceImageFile(
  file: File,
  maxDim = 1024,
  quality = 0.84,
): Promise<{ dataUrl: string; title: string; file?: File }> {
  const type = await wallImageType(file);
  const source =
    type === 'image/svg+xml'
      ? new File([checkDrawing(await file.text())], file.name, { type })
      : file.type === type
        ? file
        : new File([file], file.name, { type });
  const url = URL.createObjectURL(source);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () =>
        reject(new Error('This browser could not read the image. Try exporting it as JPEG or PNG.'));
      img.src = url;
    });
    const { naturalWidth: width, naturalHeight: height } = img;
    if (!width || !height || width * height > 50_000_000)
      throw new Error('Choose a valid image up to 50 megapixels.');
    const scale = Math.min(1, maxDim / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Cannot prepare this photo. Try a smaller image.');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // Canvas uses the default (first) frame for animated image elements.
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    if (!dataUrl.startsWith('data:image/jpeg;base64,')) throw new Error('Cannot convert this photo to JPEG.');
    return {
      dataUrl,
      title: file.name.replace(/\.[^.]+$/, '') || 'Reference Photo',
      // Use the normalized still for formats that can animate or need conversion.
      ...(type === 'image/jpeg' ? { file: source } : {}),
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}
