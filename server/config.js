import dotenv from 'dotenv';
import { randomBytes } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';

export function writeTokenFile(tokenPath, token) {
  mkdirSync(dirname(tokenPath), { recursive: true, mode: 0o700 });
  const pending = tokenPath + '.' + randomBytes(12).toString('hex');
  writeFileSync(pending, token, { flag: 'wx', mode: 0o600 });
  try {
    renameSync(pending, tokenPath);
  } catch (error) {
    try { unlinkSync(pending); } catch {}
    throw error;
  }
}

export function loadConfig({ cwd = process.cwd(), env = process.env } = {}) {
  const settings = { ...env };
  dotenv.config({ path: resolve(cwd, '.env'), processEnv: settings, quiet: true });
  const dataRoot = resolve(cwd, 'data');
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  const tokenPath = join(dataRoot, '.token');
  const tokenFromEnv = Boolean(settings.FRAMEVAULT_TOKEN);
  let token = settings.FRAMEVAULT_TOKEN;
  if (!token) {
    const pending = tokenPath + '.' + randomBytes(12).toString('hex');
    writeFileSync(pending, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
    try {
      linkSync(pending, tokenPath);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    } finally {
      unlinkSync(pending);
    }
    token = readFileSync(tokenPath, 'utf8').trim();
  }
  if (!token) throw new Error('Pairing token is empty');
  const port = Number(settings.FRAMEVAULT_PORT || 53320);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid FRAMEVAULT_PORT');
  return {
    host: settings.FRAMEVAULT_HOST || '127.0.0.1',
    port,
    token,
    tokenPath,
    tokenFromEnv,
    libraryDir: resolve(cwd, settings.FRAMEVAULT_DATA_DIR || './data/library'),
    thumbDir: join(dataRoot, 'thumbs'),
    uploadDir: join(dataRoot, 'uploads'),
    dbPath: join(dataRoot, 'library.sqlite'),
    webDir: resolve(cwd, 'web/dist')
  };
}
