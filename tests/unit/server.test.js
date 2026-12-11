import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, symlink } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../server/index.js';
import { loadConfig } from '../../server/config.js';
import { openDb } from '../../server/db.js';
import { existingSafePath, safePath, safeSegment, validateRemoteMediaUrl } from '../../server/security.js';

test('database CRUD, filters and tag associations', () => {
  const db = openDb(':memory:');
  try {
    db.create({ id: 'one', type: 'frame', site: 'example', title: 'City lights', file_path: 'one.png' });
    db.create({ id: 'two', type: 'cover', site: 'other', file_path: 'two.png' });
    assert.equal(db.update('one', { folder: 'Travel' }).title, 'City lights');
    assert.deepEqual(db.addTag('one', 'night').tags, ['night']);
    assert.deepEqual(db.addTag('one', 'night').tags, ['night']);
    assert.deepEqual(db.list({ type: 'frame', site: 'example', folder: 'Travel', q: 'LIGHTS', tag: 'night' }).map(a => a.id), ['one']);
    assert.deepEqual(db.list({ site: "' OR 1=1 --" }), []);
    assert.deepEqual(db.removeTag('one', 'night').tags, []);
    db.addTag('one', 'night');
    assert.equal(db.remove('one'), 1);
    assert.equal(db.get('one'), undefined);
    assert.deepEqual(db.list({ tag: 'night' }), []);
  } finally {
    db.close();
  }
});

test('network policy rejects local, private, mixed DNS and unsafe URLs', async () => {
  for (const url of ['file:///tmp/file', 'https://user:pass@example.com',
    'http://localhost.', 'http://2130706433', 'http://10.1.2.3',
    'http://169.254.169.254', 'http://[::ffff:7f00:1]', 'http://[fc00::1]',
    'http://[fe80::1]', 'http://100.64.0.1', 'http://198.18.0.1']) {
    await assert.rejects(validateRemoteMediaUrl(url), { status: 400 });
  }
  const publicIp = { address: '8.8.8.8' };
  await assert.rejects(validateRemoteMediaUrl('https://example.com', {
    lookupHost: async () => [publicIp, { address: '192.168.1.1' }]
  }), { status: 400 });
  assert.equal((await validateRemoteMediaUrl('https://example.com', {
    lookupHost: async () => [publicIp]
  })).hostname, 'example.com');
});

test('storage paths reject traversal and symlink escapes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'framevault-path-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const segment of ['..', '../site', '/site', 'a\\b', '%2e%2e']) {
    assert.throws(() => safeSegment(segment), { status: 400 });
  }
  assert.throws(() => safePath(root, '..', 'asset.png'), { status: 400 });
  assert.equal(safePath(root, 'site', 'asset.png'), join(root, 'site', 'asset.png'));
  await symlink(tmpdir(), join(root, 'outside'));
  await assert.rejects(existingSafePath(root, join(root, 'outside')), { status: 400 });
});

test('pairing, image ingest, media and library routes', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'framevault-server-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const config = loadConfig({ cwd, env: {} });
  assert.equal(config.token, loadConfig({ cwd, env: {} }).token);
  assert.equal((await stat(join(cwd, 'data/.token'))).mode & 0o777, 0o600);
  const app = createApp(config);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    app.locals.db.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = (path, method = 'GET', body, token) => fetch(origin + path, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { 'X-FrameVault-Token': token } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  assert.equal((await request('/api/health')).status, 200);
  assert.equal((await request('/api/pairing/info')).status, 200);
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWP4z8AAAAMBAQCc479ZAAAAAElFTkSuQmCC';
  const body = { dataUrl: 'data:image/png;base64,' + png, type: 'frame', site: 'example',
    sourceUrl: 'http://198.18.0.1/watch', title: 'City lights', timestampSec: 3 };
  assert.equal((await request('/api/ingest/image', 'POST', body)).status, 401);
  assert.equal((await request('/api/ingest/image', 'POST', body, 'incorrect')).status, 401);
  assert.equal((await request('/api/ingest/image', 'POST', { ...body, site: '../escape' }, config.token)).status, 400);
  for (const sourceUrl of ['not a URL', 'file:///tmp/file', 'https://user:pass@example.com']) {
    const rejected = await request('/api/ingest/image', 'POST', { ...body, sourceUrl }, config.token);
    assert.equal(rejected.status, 400);
    assert.deepEqual(await rejected.json(), { error: 'Invalid sourceUrl' });
  }
  const inserted = await request('/api/ingest/image', 'POST', body, config.token);
  const asset = await inserted.json();
  assert.equal(inserted.status, 201, JSON.stringify(asset));
  assert.equal(asset.source_url, body.sourceUrl);
  assert.equal(asset.width, 1);
  assert.equal(asset.height, 1);
  assert.equal(asset.timestamp_sec, 3);
  const media = await request('/api/media/' + asset.id);
  assert.deepEqual(Buffer.from(await media.arrayBuffer()), Buffer.from(png, 'base64'));
  const thumb = await request('/api/thumb/' + asset.id);
  assert.equal(thumb.headers.get('content-type'), 'image/webp');
  assert.ok((await thumb.arrayBuffer()).byteLength);
  const path = '/api/assets/' + asset.id;
  assert.equal((await request(path, 'PATCH', { folder: 'Travel' }, config.token)).status, 200);
  assert.equal((await request(path + '/tags', 'POST', { tag: 'night' }, config.token)).status, 200);
  const listed = await request('/api/assets?folder=Travel&tag=night');
  assert.deepEqual((await listed.json()).map(entry => entry.id), [asset.id]);
  assert.equal((await request(path + '/tags/night', 'DELETE', undefined, config.token)).status, 200);
  assert.equal((await request(path, 'DELETE', undefined, config.token)).status, 204);
  assert.equal((await request('/api/media/' + asset.id)).status, 404);
  await assert.rejects(stat(asset.file_path), { code: 'ENOENT' });
  await assert.rejects(stat(asset.thumb_path), { code: 'ENOENT' });

  await t.test('muxes uploaded TS and fragmented MP4 with real ffmpeg', async subtest => {
    if (spawnSync('ffmpeg', ['-version']).error?.code === 'ENOENT') {
      return subtest.skip('ffmpeg unavailable');
    }
    for (const [format, args] of [
      ['mpegts', []], ['mp4', ['-movflags', '+frag_keyframe+empty_moov']]
    ]) {
      const input = join(cwd, 'input.' + format);
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=size=32x32:rate=10',
        '-t', '1', '-c:v', 'libx264', ...args, '-f', format, input]);
      const bytes = await readFile(input);
      const init = await request('/api/ingest/hls/init', 'POST', {
        jobId: format, site: 'example', clipStartSec: 7, clipEndSec: 8
      }, config.token);
      assert.equal(init.status, 201);
      for (const chunk of [bytes.subarray(0, 4), bytes.subarray(4)]) {
        const response = await fetch(origin + '/api/ingest/hls/chunk/' + format, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', 'X-FrameVault-Token': config.token },
          body: chunk
        });
        assert.equal(response.status, 200);
      }
      const finish = await request('/api/ingest/hls/finish/' + format, 'POST', undefined, config.token);
      const clip = await finish.json();
      assert.equal(finish.status, 201, JSON.stringify(clip));
      assert.equal(clip.type, 'clip');
      assert.equal(clip.clip_start_sec, 7);
      assert.ok((await stat(clip.file_path)).size > 0);
      assert.ok((await stat(clip.thumb_path)).size > 0);
      if (!spawnSync('ffprobe', ['-version']).error) assert.equal(clip.duration_sec, 1);
    }
  });
});
