import sharp from 'sharp';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { httpError } from './security.js';

const exec = promisify(execFile);
const run = (program, args) => exec(program, args, { timeout: 120_000, maxBuffer: 1024 * 1024 });
export const imageFormats = new Map([
  ['jpeg', 'image/jpeg'], ['png', 'image/png'], ['webp', 'image/webp'],
  ['gif', 'image/gif'], ['avif', 'image/avif']
]);

export async function decodeImage(bytes, mimeType) {
  try {
    const image = sharp(bytes, { limitInputPixels: 40_000_000 });
    const metadata = await image.metadata();
    const format = metadata.format === 'heif' && metadata.compression === 'av1' ? 'avif' : metadata.format;
    if (!imageFormats.has(format) || (mimeType && imageFormats.get(format) !== mimeType)) throw new Error();
    const thumbnail = await image.rotate().resize({ width: 480, height: 480, fit: 'inside', withoutEnlargement: true }).webp().toBuffer();
    return { format, width: metadata.width, height: metadata.height, thumbnail };
  } catch {
    throw httpError(400, 'Invalid or unsupported image');
  }
}

export async function muxClip(input, output, thumb, format) {
  // Force the uploaded container demuxer so playlists cannot cause secondary reads.
  try {
    const demuxerOptions = format === 'mov' ? ['-enable_drefs', '0'] : [];
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file',
      '-f', format, ...demuxerOptions, '-i', input, '-map', '0:v:0', '-map',
      '0:a:0?', '-c', 'copy', '-movflags', '+faststart', output]);
  } catch (error) {
    if (error.code === 'ENOENT') throw httpError(503, 'ffmpeg is required for clip ingest');
    throw httpError(422, 'Uploaded media could not be muxed');
  }
  const result = { thumb_path: null };
  try {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height:format=duration', '-of', 'json', output]);
    const metadata = JSON.parse(stdout);
    result.width = metadata.streams?.[0]?.width;
    result.height = metadata.streams?.[0]?.height;
    const duration = Number(metadata.format?.duration);
    if (Number.isFinite(duration)) result.duration_sec = duration;
  } catch {
    // A muxed clip remains usable without ffprobe metadata.
  }
  try {
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-i', output, '-frames:v', '1',
      '-vf', 'scale=480:480:force_original_aspect_ratio=decrease', '-f', 'image2', '-update', '1', thumb]);
    result.thumb_path = thumb;
  } catch {
    // A clip can be saved without a thumbnail.
  }
  return result;
}
