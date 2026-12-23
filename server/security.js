import { timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { relative, resolve, isAbsolute, sep } from 'node:path';
import { realpath } from 'node:fs/promises';

export function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

export function safeSegment(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value)) {
    throw httpError(400, 'Invalid path segment');
  }
  return value;
}

export function safePath(root, ...parts) {
  const target = resolve(root, ...parts);
  const fromRoot = relative(root, target);
  if (fromRoot === '..' || fromRoot.startsWith('..' + sep) || isAbsolute(fromRoot)) {
    throw httpError(400, 'Path escapes storage directory');
  }
  return target;
}

export async function existingSafePath(root, target) {
  safePath(root, target);
  return safePath(await realpath(root), await realpath(target));
}

export function isPrivateAddress(address) {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 192 && (b === 0 || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113);
  }
  if (isIP(address) === 6) {
    const canonical = new URL('http://[' + address.split('%')[0] + ']').hostname.slice(1, -1);
    return !/^[23][0-9a-f]{3}:/.test(canonical) ||
      /^(200[12]:|3fff:)/.test(canonical);
  }
  return true;
}

export async function validateRemoteMediaUrl(value, { lookupHost = lookup } = {}) {
  let url;
  try { url = new URL(value); } catch { throw httpError(400, 'Invalid sourceUrl'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw httpError(400, 'sourceUrl must be HTTP or HTTPS without credentials');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'localhost' || /\.(localhost|local)$/.test(host)) {
    throw httpError(400, 'Local sourceUrl is disallowed');
  }
  let addresses;
  try {
    addresses = isIP(host) ? [{ address: host }] : await lookupHost(host, { all: true });
  } catch {
    throw httpError(400, 'sourceUrl host could not be resolved');
  }
  if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw httpError(400, 'Private or reserved sourceUrl is disallowed');
  }
  return url;
}

export function requireToken(getToken) {
  const resolveToken = typeof getToken === 'function' ? getToken : () => getToken;
  return (req, res, next) => {
    const token = resolveToken();
    if (typeof token !== 'string' || !token) {
      return next(httpError(401, 'Invalid pairing token'));
    }
    const expected = Buffer.from(token);
    const actual = Buffer.from(req.get('X-FrameVault-Token') || '');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      return next(httpError(401, 'Invalid pairing token'));
    }
    next();
  };
}

export function requireLocalWebOrigin(req, res, next) {
  res.removeHeader('Access-Control-Allow-Origin');
  const fetchSite = req.get('Sec-Fetch-Site')?.trim().toLowerCase();
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return next(httpError(403, 'Pairing token is only accessible from the local library page'));
  }
  const origin = req.get('Origin');
  if (origin !== undefined) {
    const parsed = URL.parse(origin);
    const host = req.get('host');
    if (!parsed || !host || parsed.protocol !== req.protocol + ':' || parsed.host !== host) {
      return next(httpError(403, 'Pairing token is only accessible from the local library page'));
    }
  }
  next();
}

export function requireLoopback(req, res, next) {
  const address = req.socket.remoteAddress?.replace(/^::ffff:/, '');
  const host = req.hostname;
  if ((!address?.startsWith('127.') && address !== '::1') ||
      !['localhost', '127.0.0.1', '[::1]'].includes(host)) {
    return next(httpError(403, 'Local Companion requires localhost'));
  }
  next();
}
