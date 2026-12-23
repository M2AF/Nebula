import { open } from 'node:fs/promises';

const maxBytes = 12 * 1024 * 1024;
const maxPixels = 16 * 1024 * 1024;

/** Read dimensions from PNG/JPEG headers without loading an image model or native decoder. */
export function imageMetadata(bytes) {
  let format, width, height;
  if (bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
      bytes.readUInt32BE(8) === 13 && bytes.toString('ascii', 12, 16) === 'IHDR') {
    format = 'png';
    width = bytes.readUInt32BE(16);
    height = bytes.readUInt32BE(20);
  } else if (bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216) {
    format = 'jpeg';
    let at = 2;
    while (at < bytes.length) {
      if (bytes[at++] !== 255) break;
      while (bytes[at] === 255) at++;
      const marker = bytes[at++];
      if (marker === 0xda || marker === 0xd9) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (at + 2 > bytes.length) break;
      const length = bytes.readUInt16BE(at);
      if (length < 2 || at + length > bytes.length) break;
      if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8) {
        height = bytes.readUInt16BE(at + 3);
        width = bytes.readUInt16BE(at + 5);
        break;
      }
      at += length;
    }
  }
  if (!format || !width || !height) throw new Error('Choose a valid PNG or baseline/progressive JPEG image.');
  if (width * height > maxPixels) throw new Error('Image exceeds 16 megapixels. Use a smaller copy for visual inspection.');
  return { format, width, height };
}

/** Caller resolves and confines the path to the selected workspace before invoking this reader. */
export async function readWorkspaceImage(file, path) {
  const handle = await open(file, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxBytes) throw new Error('Choose an image file no larger than 12 MiB.');
    // Bound the read even if another process grows the file after stat().
    const bytes = Buffer.alloc(info.size);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    const image = bytes.subarray(0, bytesRead);
    return { data: { path, ...imageMetadata(image), bytes: bytesRead,
      note: 'Image attached for visual inspection. Dimensions are from its header; alpha transparency and edit fidelity are not verified.' }, image };
  } finally { await handle.close(); }
}
