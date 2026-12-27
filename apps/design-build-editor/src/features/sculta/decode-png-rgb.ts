import { inflateSync } from 'node:zlib';

/** Decode an 8-bit RGB or RGBA PNG into packed RGB. Used when the client did not send pixels. */
export function decodePngRgb(bytes: Uint8Array): { width: number; height: number; rgb: Uint8Array } {
  if (bytes.length < 24 || bytes[0] !== 137 || bytes[1] !== 80 || bytes[2] !== 78 || bytes[3] !== 71) {
    throw new Error('PNG decode failed.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0,
    height = 0,
    bitDepth = 0,
    colorType = 0;
  const idat: Buffer[] = [];
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
    const start = offset + 8;
    const nextOffset = start + length + 4;
    if (nextOffset > bytes.length) {
      throw new Error('Corrupt or truncated PNG.');
    }
    const data = bytes.subarray(start, start + length);
    if (type === 'IHDR') {
      if (length < 13) throw new Error('Corrupt or truncated PNG.');
      const ihdrView = new DataView(data.buffer, data.byteOffset, data.byteLength);
      width = ihdrView.getUint32(0, false);
      height = ihdrView.getUint32(4, false);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error('Interlaced PNG is not supported.');
    } else if (type === 'IDAT') {
      idat.push(Buffer.from(data));
    } else if (type === 'IEND') {
      break;
    }
    offset = nextOffset;
  }
  if (!width || !height || width < 32 || width > 1600 || height < 32 || height > 1600) {
    throw new Error('Use a PNG between 32 and 1600 pixels on each side.');
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error('Use an 8-bit RGB or RGBA PNG, or let the browser decode the photo.');
  }
  if (idat.length === 0) {
    throw new Error('Corrupt or truncated PNG.');
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const expectedRaw = height * (1 + stride);
  const raw = inflateSync(Buffer.concat(idat), { maxOutputLength: expectedRaw });
  if (raw.length < expectedRaw) {
    throw new Error('Corrupt or truncated PNG.');
  }
  const rgb = new Uint8Array(width * height * 3);
  let src = 0;
  const prev = new Uint8Array(stride);
  const row = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[src++];
    for (let i = 0; i < stride; i++) {
      const x = raw[src++];
      const a = i >= bpp ? row[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let val = x;
      if (filter === 1) val = (x + a) & 255;
      else if (filter === 2) val = (x + b) & 255;
      else if (filter === 3) val = (x + ((a + b) >> 1)) & 255;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a),
          pb = Math.abs(p - b),
          pc = Math.abs(p - c);
        val = (x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      } else if (filter !== 0) {
        throw new Error('Unsupported PNG filter.');
      }
      row[i] = val;
    }
    for (let x = 0; x < width; x++) {
      const di = (y * width + x) * 3;
      const si = x * bpp;
      rgb[di] = row[si];
      rgb[di + 1] = row[si + 1];
      rgb[di + 2] = row[si + 2];
    }
    prev.set(row);
  }
  return { width, height, rgb };
}

export function decodeDataUrlPngRgb(dataUrl: string): { width: number; height: number; rgb: Uint8Array } {
  const match = dataUrl.match(/^data:image\/png;base64,([A-Za-z0-9+/]+=*)$/i);
  if (!match) throw new Error('Send decoded photo pixels, or a PNG data URL.');
  return decodePngRgb(Buffer.from(match[1], 'base64'));
}
