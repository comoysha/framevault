import { test, expect, chromium } from '@playwright/test';
import { existsSync } from 'node:fs';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fixture = new URL('./fixtures/mock-video.html', import.meta.url);
const dist = resolve(root, 'web/dist');
const extension = resolve(process.env.FRAMEVAULT_EXTENSION_DIR ?? join(root, 'extension'));
const manifest = join(extension, 'manifest.json');
const contentTypes = { '.js': 'text/javascript', '.css': 'text/css' };
const captures = [
  { id: 'frame-1', type: 'frame', title: 'Motion study', site: 'generic', folder: 'References', tags: ['motion'], timestamp_sec: 12.9, created_at: '2026-12-11T02:00:00Z' },
  { id: 'clip-1', type: 'clip', title: 'Color study', site: 'youtube', folder: '', tags: [], timestamp_sec: 4, created_at: '2026-12-10T02:00:00Z' },
];

let server;
let origin;
let assets;

test.beforeAll(async () => {
  assets = structuredClone(captures);
  server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    const json = (value) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(value));
    };
    try {
      if (pathname === '/api/health') return json({ ok: true });
      if (pathname === '/api/assets') return json({ assets: assets.map((asset) => ({
        ...asset, source_url: `${origin}/mock-video.html`,
      })) });
      if (pathname.startsWith('/api/assets/frame-1') && req.method !== 'GET') {
        if (req.headers['x-framevault-token'] !== 'test-pairing-token') {
          res.writeHead(401).end();
          return;
        }
        let body = '';
        for await (const chunk of req) body += chunk;
        if (req.method === 'PATCH') Object.assign(assets[0], JSON.parse(body));
        if (req.method === 'POST') assets[0].tags.push(JSON.parse(body).tag);
        if (req.method === 'DELETE') {
          const tag = decodeURIComponent(pathname.split('/').at(-1));
          assets[0].tags = assets[0].tags.filter((value) => value !== tag);
        }
        return json(assets[0]);
      }
      const file = pathname === '/' ? join(dist, 'index.html') : resolve(dist, '.' + pathname);
      if (!file.startsWith(dist + sep)) {
        res.writeHead(404).end();
        return;
      }
      const isPage = pathname === '/' || pathname === '/mock-video.html';
      const body = await readFile(pathname === '/mock-video.html' ? fixture : file);
      res.setHeader('Content-Type', isPage ? 'text/html; charset=utf-8' :
        contentTypes[file.slice(file.lastIndexOf('.'))] ?? 'application/octet-stream');
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  // Let the OS assign an unused loopback port for each test worker.
  await new Promise((done, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', done);
  });
  origin = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(async () => {
  if (server?.listening) await new Promise((done) => server.close(done));
});

async function expectSeek(page, query) {
  await page.goto(`${origin}/mock-video.html?${query}`);
  await expect(page.locator('video')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Storyboard' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Transcript' })).toBeVisible();
  await expect.poll(() => page.locator('video').evaluate((video) => video.currentTime))
    .toBeCloseTo(12, 1);
}

test('the fixture loads and seeks from the query timestamp', async ({ page }) => {
  await expectSeek(page, 't=12');
});

test('the extension seeks from the query timestamp', async () => {
  test.skip(!existsSync(manifest), 'Extension checkout is absent.');
  const profile = await mkdtemp(join(tmpdir(), 'framevault-extension-'));
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    await expectSeek(context.pages()[0] ?? await context.newPage(), 't=12&extensionOnly=1');
  } finally {
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test('the built library renders, filters, edits and opens a clip preview', async ({ page }) => {
  expect(existsSync(join(dist, 'index.html')), 'Run npm run build in web first.').toBe(true);
  await page.goto(origin);
  await expect(page.getByRole('heading', { name: 'Visual Library' })).toBeVisible();
  await expect(page.getByText('Connected', { exact: true })).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(2);
  await page.getByRole('button', { name: 'Timeline' }).click();
  await expect(page.getByRole('heading', { name: 'December 11, 2026 UTC+8' })).toBeVisible();
  await page.getByLabel('Search', { exact: true }).fill('Motion');
  await expect(page.getByRole('article')).toHaveCount(1);
  await expect(page.getByRole('link', { name: /jump back/i })).toHaveAttribute('href', `${origin}/mock-video.html#t=12`);
  await page.locator('summary').click();
  await page.getByLabel('Pairing token').fill('test-pairing-token');
  await page.getByRole('button', { name: 'Apply token' }).click();
  await page.locator('summary').click();
  await page.getByRole('button', { name: 'Edit Motion study' }).click();
  await page.getByLabel('Folder / Collection').fill('Projects');
  await page.getByRole('textbox', { name: /Tags/ }).fill('color');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('generic / Projects')).toBeVisible();
  await expect(page.getByRole('listitem')).toHaveText('color');
  await page.getByLabel('Search', { exact: true }).clear();
  await page.getByRole('button', { name: 'Preview Color study' }).click();
  await expect(page.getByRole('dialog').locator('video')).toHaveAttribute('src', '/api/media/clip-1');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
