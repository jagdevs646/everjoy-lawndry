import { PNG } from 'pngjs';
import decodeQr from 'jsqr';
import { upiIdFromText } from '../shared/upi.js';
import { db } from './db.js';

// Uploaded names are unique. Cache the result per workspace and image until it is replaced.
const recipients = new Map<string, string>();
const maxPixels = 4_000_000;

export async function upiRecipientFromPng(workspace: number, name: string) {
  const key = workspace + '/' + name;
  const cached = recipients.get(key);
  if (cached !== undefined) return cached;
  const file = await db.get<{ mime: string; data: Uint8Array }>('SELECT mime, data FROM files WHERE name = ?', [name]);
  if (!file || file.mime !== 'image/png') return '';

  let recipient = '';
  const bytes = Buffer.from(file.data);
  // Read the dimensions before inflating the image to bound memory and CPU use.
  if (bytes.length >= 29 && bytes.toString('ascii', 12, 16) === 'IHDR' && bytes[28] === 0) {
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    if (width > 0 && height > 0 && width * height <= maxPixels) {
      try {
        const png = PNG.sync.read(bytes);
        const pixels = new Uint8ClampedArray(png.data.buffer, png.data.byteOffset, png.data.byteLength);
        recipient = upiIdFromText(decodeQr(pixels, png.width, png.height)?.data ?? '');
      } catch { /* The image remains available to scan manually. */ }
    }
  }

  if (recipients.size >= 32) recipients.clear();
  recipients.set(key, recipient);
  return recipient;
}
