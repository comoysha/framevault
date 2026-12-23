import express from 'express';
import cors from 'cors';
import { randomBytes } from 'node:crypto';
import { mkdirSync, existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, writeTokenFile } from './config.js';
import { openDb } from './db.js';
import { ingestRouter, inputText } from './ingest.js';
import { existingSafePath, httpError, requireLocalWebOrigin, requireLoopback, requireToken, safePath } from './security.js';

export function createApp(config = loadConfig()) {
  for (const dir of [config.libraryDir, config.thumbDir, config.uploadDir]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const db = openDb(config.dbPath);
  const app = express();
  let currentToken = config.token;
  const isPaired = () => Boolean(db.getMeta('paired_at'));
  const markPaired = () => db.setMeta('paired_at', new Date().toISOString());
  const canRegenerate = () => !config.tokenFromEnv && Boolean(config.tokenPath);
  app.locals.db = db;
  app.disable('x-powered-by');
  app.use(requireLoopback);

  const localPairing = express.Router();
  localPairing.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  }, requireLocalWebOrigin);
  localPairing.get('/status', (req, res) => {
    res.json({
      paired: isPaired(),
      token: currentToken,
      port: config.port,
      canRegenerate: canRegenerate()
    });
  });
  localPairing.post('/regenerate', express.json({ limit: '4kb' }), (req, res) => {
    if (config.tokenFromEnv) {
      throw httpError(400, 'Pairing token is fixed by FRAMEVAULT_TOKEN and cannot be regenerated');
    }
    if (!config.tokenPath) {
      throw httpError(400, 'Pairing token file is not configured');
    }
    if (isPaired() && req.body?.force !== true) {
      throw httpError(409, 'Pairing token cannot be regenerated while an extension is paired');
    }
    const nextToken = randomBytes(32).toString('hex');
    writeTokenFile(config.tokenPath, nextToken);
    currentToken = nextToken;
    db.deleteMeta('paired_at');
    res.json({ paired: false, token: currentToken, port: config.port });
  });
  localPairing.all(['/status', '/regenerate'], (req, res) => {
    res.status(405).json({ error: 'Method not allowed' });
  });
  app.use('/api/pairing', (req, res, next) => {
    const normalized = req.path.toLowerCase().replace(/\/+$/, '');
    if (normalized === '/status' || normalized === '/regenerate') return localPairing(req, res, next);
    next();
  });

  app.use('/api', cors({
    origin: /^chrome-extension:\/\/[a-p]{32}$/,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'X-FrameVault-Token']
  }));
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.get('/api/health', (req, res) => res.json({ ok: true }));
  app.get('/api/pairing/info', (req, res) => res.json({
    paired: isPaired(),
    tokenRequired: true,
    port: config.port
  }));
  const authenticate = requireToken(() => currentToken);
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    authenticate(req, res, next);
  });
  app.post('/api/pairing/verify', (req, res) => {
    markPaired();
    res.json({ valid: true, paired: true, port: config.port });
  });
  app.use('/api/ingest', ingestRouter(config, db));

  const api = express.Router();
  api.use(express.json({ limit: '32kb' }));
  api.param('id', (req, res, next, id) => {
    req.asset = db.get(id);
    next(req.asset ? undefined : httpError(404, 'Asset not found'));
  });
  api.get('/assets', (req, res) => {
    const filters = {};
    for (const key of ['site', 'type', 'tag', 'folder', 'q']) {
      if (req.query[key] !== undefined) filters[key] = inputText(req.query[key], key);
    }
    res.json(db.list(filters));
  });
  api.patch('/assets/:id', (req, res) => {
    const updates = {};
    for (const key of ['title', 'folder']) {
      if (req.body?.[key] !== undefined) updates[key] = inputText(req.body[key], key);
    }
    res.json(db.update(req.asset.id, updates));
  });
  api.post('/assets/:id/tags', (req, res) => {
    const name = inputText(req.body?.tag ?? req.body?.name, 'tag', 128);
    if (!name) throw httpError(400, 'Tag is empty');
    res.json(db.addTag(req.asset.id, name));
  });
  api.delete('/assets/:id/tags/:tag', (req, res) => {
    res.json(db.removeTag(req.asset.id, inputText(req.params.tag, 'tag', 128)));
  });
  api.delete('/assets/:id', async (req, res) => {
    for (const [root, path] of [[config.libraryDir, req.asset.file_path], [config.thumbDir, req.asset.thumb_path]]) {
      if (!path) continue;
      try {
        await existingSafePath(root, path);
        await rm(safePath(root, path), { force: true });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    db.remove(req.asset.id);
    res.sendStatus(204);
  });
  for (const [route, field, root] of [
    ['media', 'file_path', config.libraryDir], ['thumb', 'thumb_path', config.thumbDir]
  ]) {
    api.get('/' + route + '/:id', async (req, res) => {
      if (!req.asset[field]) throw httpError(404, 'Media not found');
      const path = await existingSafePath(root, req.asset[field]);
      res.sendFile(path);
    });
  }
  app.use('/api', api, (req, res) => res.status(404).json({ error: 'API route not found' }));
  const webIndex = join(config.webDir, 'index.html');
  if (existsSync(webIndex)) {
    app.use(express.static(config.webDir));
    app.get('/{*path}', (req, res, next) => {
      if (req.accepts('html')) return res.sendFile(webIndex);
      next();
    });
  }
  app.get('/', (req, res) => res.type('text').send('FrameVault Local Companion'));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status ?? (error.code === 'ENOENT' ? 404 : 500);
    if (status >= 500 && !error.status) console.error(error);
    res.status(status).json({ error: status === 500 ? 'Internal server error' :
      status === 404 ? 'Resource not found' : error.message });
  });
  return app;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = loadConfig();
  createApp(config).listen(config.port, config.host, () => {
    console.log('FrameVault listening on ' + config.host + ':' + config.port);
  });
}
