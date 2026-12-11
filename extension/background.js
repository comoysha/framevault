importScripts('core/hls-utils.js', 'core/companion-client.js');
const fv = globalThis.FrameVault;
const candidates = new Map();
const jobs = new Map();
let creatingOffscreen;

chrome.webRequest.onResponseStarted.addListener(({tabId, frameId, url, responseHeaders, statusCode}) => {
  if (tabId < 0 || statusCode >= 400) return;
  const type = responseHeaders?.find(header => header.name.toLowerCase() === 'content-type')?.value;
  if (!/\.m3u8$/i.test(new URL(url).pathname) && !/mpegurl/i.test(type || '')) return;
  try {
    const safe = fv.publicMediaUrl(url);
    const frames = candidates.get(tabId) ?? new Map();
    const urls = frames.get(frameId) ?? new Set();
    urls.delete(safe);
    urls.add(safe);
    if (urls.size > 24) urls.delete(urls.values().next().value);
    frames.set(frameId, urls);
    candidates.set(tabId, frames);
  } catch {}
}, {urls: ['http://*/*', 'https://*/*']}, ['responseHeaders']);

chrome.tabs.onRemoved.addListener((id) => candidates.delete(id));
chrome.tabs.onUpdated.addListener((id, change) => {
  if (change.status === 'loading' && change.url) candidates.delete(id);
});

function metadata(message, sender) {
  const source = new URL(sender.url);
  if (!/^https?:$/.test(source.protocol)) throw new Error('Invalid capture source.');
  source.username = '';
  source.password = '';
  const time = message.timestampSec;
  return {
    title: String(message.title || source.hostname).slice(0, 240),
    site: String(message.site || 'generic').toLowerCase().replace(/[^a-z0-9.-]+/g, '-')
      .replace(/^[^a-z0-9]+/, '').slice(0, 64) || 'generic',
    sourceUrl: source.href,
    timestampSec: Number.isFinite(time) && time >= 0 ? time : null
  };
}

async function saveImage(message, sender) {
  let {dataUrl} = message;
  const type = message.type === 'cover' ? 'cover' : 'frame';
  if (type === 'cover' && !dataUrl && message.url) {
    const remote = fv.publicMediaUrl(message.url);
    const response = await fetch(remote, {
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(12000)
    });
    const mime = response.headers.get('content-type')?.split(';')[0];
    if (!response.ok || !/^image\/(?:png|jpeg|webp|gif|avif)$/i.test(mime || '')) {
      throw new Error('The cover is unavailable.');
    }
    const reader = response.body.getReader();
    const parts = [];
    let length = 0;
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 12_000_000) {
        await reader.cancel();
        throw new Error('The cover exceeds the size limit.');
      }
      parts.push(value);
    }
    const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    dataUrl = 'data:' + mime + ';base64,' + btoa(binary);
  }
  const mimeType = /^data:(image\/(?:jpeg|png|webp|avif|gif));base64,[a-z0-9+/]+=*$/i.exec(dataUrl || '')?.[1];
  if (!mimeType || dataUrl.length > 17_000_000) throw new Error('Invalid or oversized image.');
  const meta = metadata(message, sender);
  try {
    const asset = await fv.companionRequest(await chrome.storage.local.get(), '/api/ingest/image', {
      ...meta, type, dataUrl, mimeType
    });
    return {destination: 'library', asset};
  } catch (error) {
    if (!error.unreachable) throw error;
    const extension = mimeType === 'image/jpeg' ? 'jpg' : mimeType.split('/')[1];
    const name = meta.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(0, 96) || 'capture';
    const downloadId = await chrome.downloads.download({
      url: dataUrl, filename: 'FrameVault/' + name + '-' + type + '.' + extension, conflictAction: 'uniquify'
    });
    return {destination: 'downloads', downloadId};
  }
}

async function subtitleRequest(value, sender) {
  const source = new URL(sender.url);
  const url = new URL(value);
  const apiPaths = ['/x/web-interface/view', '/pgc/view/web/season', '/x/player/wbi/v2', '/x/player/videoshot'];
  const bilibili = host => host === 'bilibili.com' || host.endsWith('.bilibili.com');
  const track = (bilibili(url.hostname) || url.hostname.endsWith('.hdslb.com')) &&
    /^\/(?:bfs\/)?(?:ai_)?subtitle\//.test(url.pathname);
  const api = url.hostname === 'api.bilibili.com' && apiPaths.includes(url.pathname);
  if (!bilibili(source.hostname) || url.protocol !== 'https:' || url.username || url.password ||
      url.port || (!api && !track)) throw new Error('Subtitle URL is outside the Bilibili policy.');
  const response = await fetch(url, {
    credentials: api ? 'include' : 'omit', redirect: 'error', signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw new Error('Subtitle request returned HTTP ' + response.status + '.');
  return {data: await response.json()};
}

async function openOffscreen() {
  if (creatingOffscreen) return creatingOffscreen;
  creatingOffscreen = (async () => {
    const contexts = await chrome.runtime.getContexts({contextTypes: ['OFFSCREEN_DOCUMENT']});
    if (!contexts.length) await chrome.offscreen.createDocument({
      url: 'offscreen.html', reasons: ['BLOBS'], justification: 'Read media segments as binary blobs and upload clips.'
    });
  })();
  try { await creatingOffscreen; } finally { creatingOffscreen = undefined; }
}

async function startClip(message, sender) {
  const key = sender.tab.id + ':' + sender.frameId;
  if (jobs.has(key)) throw new Error('A clip export is already running.');
  const url = fv.publicMediaUrl(message.url);
  if (!candidates.get(sender.tab.id)?.get(sender.frameId)?.has(url) &&
      !/\.m3u8$/i.test(new URL(url).pathname)) throw new Error('Choose an HLS playlist.');
  const task = (async () => {
    await openOffscreen();
    return chrome.runtime.sendMessage({
      action: 'offscreen-upload', url, settings: await chrome.storage.local.get(['companionPort', 'companionToken']),
      metadata: {...metadata(message, sender), clipStartSec: message.clipStartSec, clipEndSec: message.clipEndSec}
    });
  })();
  jobs.set(key, task);
  try { return await task; } finally { jobs.delete(key); }
}

async function runInTab(tabId, command) {
  if (!Number.isInteger(tabId)) throw new Error('No active browser tab.');
  const frames = await chrome.scripting.executeScript({
    target: {tabId, allFrames: true},
    func: () => Math.max(0, ...Array.from(document.querySelectorAll('video'),
      video => video.clientWidth * video.clientHeight || 1))
  }).catch(() => []);
  const frameId = frames.sort((a, b) => b.result - a.result)[0]?.frameId ?? 0;
  try {
    return await chrome.tabs.sendMessage(tabId, {action: 'page-command', command}, {frameId});
  } catch {
    throw new Error('Open a video page and reload it after installing FrameVault.');
  }
}

chrome.commands.onCommand.addListener((command, tab) => {
  runInTab(tab?.id, command).catch(() => {});
});
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message.action === 'clip-heartbeat' && sender.url === chrome.runtime.getURL('offscreen.html')) {
    reply(true);
    return;
  }
  let result;
  if (sender.url === chrome.runtime.getURL('popup/popup.html') && message.action === 'tab-command') {
    result = chrome.tabs.query({active: true, currentWindow: true}).then(([tab]) => runInTab(tab?.id, message.command));
  } else if (sender.tab && message.action === 'save-image') result = saveImage(message, sender);
  else if (sender.tab && message.action === 'bilibili-json') result = subtitleRequest(message.url, sender);
  else if (sender.tab && message.action === 'list-hls') {
    result = Promise.resolve({urls: [...(candidates.get(sender.tab.id)?.get(sender.frameId) ?? [])].reverse()});
  } else if (sender.tab && message.action === 'start-clip') result = startClip(message, sender);
  else return;
  result.then(reply, error => reply({error: error.message}));
  return true;
});
