import { Router, json, raw } from 'express';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { decodeImage, muxClip } from './media.js';
import { existingSafePath, httpError, safePath, safeSegment } from './security.js';

export function inputText(value, name, max = 1000) {
  if (typeof value !== 'string' || value.length > max) throw httpError(400, 'Invalid ' + name);
  return value.trim();
}

function metadata(body) {
  const site = safeSegment(body.site);
  const source = body.sourceUrl == null || body.sourceUrl === '' ? null :
    URL.parse(inputText(body.sourceUrl, 'sourceUrl', 8192));
  if (body.sourceUrl != null && body.sourceUrl !== '' &&
      (!source || !['http:', 'https:'].includes(source.protocol) || source.username || source.password)) {
    throw httpError(400, 'Invalid sourceUrl');
  }
  return {
    site,
    source_url: source?.href ?? null,
    title: inputText(body.title ?? '', 'title'),
    folder: inputText(body.folder ?? '', 'folder')
  };
}

function seconds(value) {
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw httpError(400, 'Invalid timestamp');
  }
  return value;
}

async function assetPaths(config, site, extension, thumbnailExtension) {
  const id = randomUUID();
  const dir = safePath(config.libraryDir, site);
  await mkdir(dir, { recursive: true });
  await existingSafePath(config.libraryDir, dir);
  return {
    id,
    file_path: safePath(dir, id + '.' + extension),
    thumb_path: safePath(config.thumbDir, id + '.' + thumbnailExtension)
  };
}

const remove = path => rm(path, { force: true });
const maxUpload = 512 * 1024 * 1024;

export function ingestRouter(config, db) {
  const router = Router();
  const jobs = new Map();
  router.post('/image', json({ limit: '28mb' }), async (req, res) => {
    const body = req.body ?? {};
    if (!['frame', 'cover'].includes(body.type)) throw httpError(400, 'Invalid image type');
    const match = typeof body.dataUrl === 'string' && /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(body.dataUrl);
    if (body.dataUrl !== undefined && !match) throw httpError(400, 'Invalid image data URL');
    const encoded = match ? match[2] : body.base64;
    if (typeof encoded !== 'string' || !encoded || encoded.length % 4 === 1 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw httpError(400, 'Invalid image base64');
    if (match && body.mimeType && match[1] !== body.mimeType) throw httpError(400, 'Conflicting image MIME types');
    const fields = metadata(body);
    const timestamp = seconds(body.timestampSec);
    const image = await decodeImage(Buffer.from(encoded, 'base64'), body.mimeType ?? match?.[1]);
    const paths = await assetPaths(config, fields.site, image.format, 'webp');
    try {
      await writeFile(paths.file_path, Buffer.from(encoded, 'base64'), { flag: 'wx' });
      await writeFile(paths.thumb_path, image.thumbnail, { flag: 'wx' });
      const asset = db.create({ ...fields, ...paths, type: body.type,
        timestamp_sec: timestamp, width: image.width, height: image.height });
      if (!db.getMeta('paired_at')) db.setMeta('paired_at', new Date().toISOString());
      res.status(201).json(asset);
    } catch (error) {
      await Promise.all([remove(paths.file_path), remove(paths.thumb_path)]);
      throw error;
    }
  });

  function getJob(id) {
    const job = jobs.get(safeSegment(id));
    if (!job) throw httpError(404, 'Upload job not found');
    if (job.busy) throw httpError(409, 'Upload job is busy');
    return job;
  }

  async function expire(id, job) {
    jobs.delete(id);
    clearTimeout(job.timer);
    await rm(job.dir, { recursive: true, force: true });
  }

  function renew(id, job) {
    clearTimeout(job.timer);
    job.timer = setTimeout(() => {
      if (job.busy) renew(id, job);
      else expire(id, job).catch(console.error);
    }, 30 * 60 * 1000);
    job.timer.unref();
  }

  router.post(['/hls', '/hls/init'], json({ limit: '32kb' }), async (req, res) => {
    const body = req.body ?? {};
    const id = safeSegment(body.jobId ?? randomUUID());
    const start = seconds(body.clipStartSec);
    const end = seconds(body.clipEndSec);
    if (start !== null && end !== null && end <= start) throw httpError(400, 'Invalid clip interval');
    const fields = metadata(body);
    if (jobs.has(id)) throw httpError(409, 'Upload job already exists');
    if (jobs.size >= 8) throw httpError(429, 'Too many active uploads');
    const job = { fields, start, end, size: 0, busy: true };
    jobs.set(id, job);
    try {
      job.dir = await mkdtemp(safePath(config.uploadDir, 'job-'));
      job.input = safePath(job.dir, 'upload');
      job.busy = false;
      renew(id, job);
      res.status(201).json({ jobId: id });
    } catch (error) {
      jobs.delete(id);
      throw error;
    }
  });

  router.post('/hls/chunk/:jobId', raw({ type: 'application/octet-stream', limit: '32mb' }), async (req, res) => {
    const id = req.params.jobId;
    const job = getJob(id);
    const bytes = req.body;
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw httpError(400, 'Expected an octet-stream chunk');
    if (job.size + bytes.length > maxUpload) throw httpError(413, 'Upload exceeds size limit');
    job.busy = true;
    try {
      await appendFile(job.input, bytes);
      if (!job.size) job.header = bytes.subarray(0, 8);
      else if (job.header.length < 8) job.header = Buffer.concat([job.header, bytes.subarray(0, 8)]).subarray(0, 8);
      job.size += bytes.length;
      renew(id, job);
      res.json({ jobId: id, bytesReceived: job.size });
    } catch (error) {
      await expire(id, job);
      throw error;
    } finally {
      job.busy = false;
    }
  });

  router.post('/hls/finish/:jobId', async (req, res) => {
    const id = req.params.jobId;
    const job = getJob(id);
    if (!job.size) throw httpError(400, 'Upload has no chunks');
    job.busy = true;
    let paths;
    try {
      const mp4Box = job.header.toString('ascii', 4, 8);
      const format = job.header[0] === 0x47 ? 'mpegts' :
        ['ftyp', 'styp', 'moov'].includes(mp4Box) ? 'mov' : null;
      if (!format) throw httpError(400, 'Expected MPEG-TS or fragmented MP4');
      paths = await assetPaths(config, job.fields.site, 'mp4', 'jpg');
      const media = await muxClip(job.input, paths.file_path, paths.thumb_path, format);
      if (!media.thumb_path) await remove(paths.thumb_path);
      const asset = db.create({ ...job.fields, ...paths, ...media, type: 'clip',
        clip_start_sec: job.start, clip_end_sec: job.end });
      if (!db.getMeta('paired_at')) db.setMeta('paired_at', new Date().toISOString());
      res.status(201).json(asset);
    } catch (error) {
      if (paths) await Promise.all([remove(paths.file_path), remove(paths.thumb_path)]);
      throw error;
    } finally {
      await expire(id, job);
    }
  });
  return router;
}
