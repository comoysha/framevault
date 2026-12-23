import { test, expect, chromium } from '@playwright/test';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createServer } from 'node:http';
import express from 'express';
import { createApp } from '../../server/index.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/mock-video.html', import.meta.url));
const dist = resolve(root, 'web/dist');
const extension = resolve(process.env.FRAMEVAULT_EXTENSION_DIR ?? join(root, 'extension'));
const manifest = join(extension, 'manifest.json');
const token = 'test-pairing-token';
const executablePath = process.env.FRAMEVAULT_CHROMIUM_EXECUTABLE;
if (executablePath) test.use({ launchOptions: { executablePath } });

let server;
let app;
let origin;
let dataDir;

test.beforeEach(async () => {
  expect(existsSync(join(dist, 'index.html')), 'Run npm run build first.').toBe(true);
  dataDir = await mkdtemp(join(tmpdir(), 'framevault-library-'));
  app = createApp({
    token, webDir: dist, dbPath: join(dataDir, 'library.sqlite'),
    libraryDir: join(dataDir, 'library'), thumbDir: join(dataDir, 'thumbs'),
    uploadDir: join(dataDir, 'uploads'),
  });
  const appWrapper = express();
  appWrapper.get('/mock-video.html', (req, res) => res.sendFile(fixture, { dotfiles: 'allow' }));
  appWrapper.use(app);
  server = createServer(appWrapper);
  await new Promise((done, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', done);
  });
  origin = `http://127.0.0.1:${server.address().port}`;
});

test.afterEach(async () => {
  if (server?.listening) await new Promise((done) => server.close(done));
  app?.locals.db.close();
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

async function expectSeek(page, url) {
  await page.goto(url);
  await expect(page.locator('video')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Storyboard' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Transcript' })).toBeVisible();
  await expect.poll(() => page.locator('video').evaluate((video) => video.currentTime))
    .toBeCloseTo(12, 1);
}

test('the fixture loads and seeks from the query timestamp', async ({ page }) => {
  await expectSeek(page, `${origin}/mock-video.html?t=12`);
});

test('the extension seeks, captures a frame and saves it to the library', async ({ page: library }) => {
  expect(existsSync(manifest), 'Extension checkout is absent.').toBe(true);
  const profile = await mkdtemp(join(tmpdir(), 'framevault-extension-'));
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      executablePath,
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    const page = context.pages()[0] ?? await context.newPage();
    const sourceUrl = `${origin}/mock-video.html?t=12&extensionOnly=1`;
    await expectSeek(page, sourceUrl);
    await page.waitForFunction(() => {
      const video = document.querySelector('video');
      return !video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
    });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const options = await context.newPage();
    await options.goto(new URL('/options/options.html', worker.url()).href);
    const result = await options.evaluate(async ({ companionPort, companionToken, sourceUrl }) => {
      await chrome.storage.local.set({ companionPort, companionToken });
      const [tab] = (await chrome.tabs.query({})).filter((entry) => entry.url === sourceUrl);
      return chrome.tabs.sendMessage(tab.id, { action: 'page-command', command: 'capture-frame' });
    }, { companionPort: server.address().port, companionToken: token, sourceUrl });
    expect(result).toMatchObject({ destination: 'library' });
    const [asset] = app.locals.db.list();
    expect(asset).toMatchObject({ type: 'frame', source_url: sourceUrl, timestamp_sec: 12 });
    await library.goto(origin);
    await expect(library.getByRole('article').filter({ hasText: 'FrameVault video fixture' })).toBeVisible();
    expect((await library.request.get(`${origin}/api/thumb/${asset.id}`)).ok()).toBe(true);
  } finally {
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test('the built library guides pairing, filters, edits, previews and deletes assets', async ({ page }) => {
  const db = app.locals.db;
  const framePath = join(dataDir, 'library', 'frame.png');
  const thumbPath = join(dataDir, 'thumbs', 'frame-1.webp');
  await writeFile(framePath, Buffer.from('fake-frame'));
  await writeFile(thumbPath, Buffer.from('fake-thumb'));
  db.create({ id: 'frame-1', type: 'frame', title: 'Motion study', site: 'generic',
    folder: 'References', timestamp_sec: 12.9, source_url: `${origin}/mock-video.html`,
    file_path: framePath, thumb_path: thumbPath });
  db.addTag('frame-1', 'motion');
  db.create({ id: 'clip-1', type: 'clip', title: 'Color study', site: 'youtube',
    file_path: 'clip.mp4', source_url: `${origin}/mock-video.html`, clip_start_sec: 4 });
  await page.goto(origin);
  await expect(page.getByRole('heading', { name: 'Visual Library' })).toBeVisible();
  await expect(page.getByText('Waiting for extension', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Connect browser extension' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy pairing token' })).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(2);
  await page.getByRole('button', { name: 'Timeline' }).click();
  await expect(page.getByRole('heading', { name: /UTC\+8/ }).first()).toBeVisible();
  await page.getByLabel('Search', { exact: true }).fill('Motion');
  await expect(page.getByRole('article')).toHaveCount(1);
  await expect(page.getByRole('link', { name: /jump back/i })).toHaveAttribute('href', `${origin}/mock-video.html#t=12`);
  await page.getByRole('button', { name: 'Edit Motion study' }).click();
  await page.getByLabel('Folder / Collection').fill('Projects');
  await page.getByRole('textbox', { name: /Tags/ }).fill('color');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('generic / Projects')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Tags' }).getByRole('listitem')).toHaveText('color');

  // Verify extension pairing switches UI automatically to Extension connected and hides guide/regenerate
  const verify = await page.request.post(`${origin}/api/pairing/verify`, {
    headers: { 'X-FrameVault-Token': token }
  });
  expect(verify.ok()).toBe(true);
  await expect(page.getByText('Extension connected', { exact: true })).toBeVisible({ timeout: 5000 });
  await expect(page.getByRole('region', { name: 'Connect browser extension' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Regenerate token' })).toHaveCount(0);
  await page.locator('summary', { hasText: 'Pairing' }).click();
  await expect(page.getByRole('button', { name: 'Copy pairing token' })).toBeVisible();
  await page.locator('summary', { hasText: 'Pairing' }).click();

  // Delete Motion study via card Delete button + confirmation modal
  await page.getByRole('button', { name: 'Delete Motion study' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('button', { name: 'Delete capture' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('article').filter({ hasText: 'Motion study' })).toHaveCount(0);
  expect(db.get('frame-1')).toBeUndefined();
  await expect(stat(framePath)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(stat(thumbPath)).rejects.toMatchObject({ code: 'ENOENT' });

  await page.getByLabel('Search', { exact: true }).clear();
  const clip = page.getByRole('article').filter({ hasText: 'Color study' });
  await expect(clip.getByRole('link', { name: /jump back/i })).toHaveAttribute('href', `${origin}/mock-video.html#t=4`);
  await page.getByRole('button', { name: 'Preview Color study' }).click();
  await expect(page.getByRole('dialog').locator('video')).toHaveAttribute('src', '/api/media/clip-1');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
