const fv = globalThis.FrameVault;

async function readMedia(url, asText) {
  const response = await fetch(fv.publicMediaUrl(url), {
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(20000)
  });
  if (!response.ok || !response.body) throw new Error('Media server returned HTTP ' + response.status + '.');
  const limit = asText ? 2 * 1024 * 1024 : 32 * 1024 * 1024;
  const reader = response.body.getReader();
  const parts = [];
  let length = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel();
      throw new Error('HLS resource exceeds the size limit.');
    }
    parts.push(value);
  }
  const blob = new Blob(parts);
  return asText ? blob.text() : blob.arrayBuffer();
}

async function upload({url, metadata, settings}) {
  const {clipStartSec, clipEndSec} = metadata;
  if (!Number.isFinite(clipStartSec) || !Number.isFinite(clipEndSec) ||
      clipStartSec < 0 || clipEndSec <= clipStartSec || clipEndSec - clipStartSec > 600) {
    throw new Error('Choose a valid clip window of up to 10 minutes.');
  }
  let playlist;
  for (let depth = 0; depth < 4; depth += 1) {
    playlist = fv.readPlaylist(await readMedia(url, true), url);
    if (!playlist.variants.length) break;
    url = playlist.variants[0];
  }
  if (!playlist.ended || !playlist.segments.length) throw new Error('Clip export requires an on-demand HLS playlist.');
  const segments = playlist.segments.filter(segment => segment.end > clipStartSec && segment.start < clipEndSec);
  if (!segments.length || segments.length > 300 || clipEndSec > playlist.segments.at(-1).end + 0.05) {
    throw new Error('The requested clip is outside the playlist or has too many segments.');
  }
  const jobId = crypto.randomUUID();
  const init = await fv.companionRequest(settings, '/api/ingest/hls/init', {
    ...metadata, jobId, clipStartSec: segments[0].start, clipEndSec: segments.at(-1).end
  });
  const id = encodeURIComponent(init.jobId ?? jobId);
  const chunkPath = '/api/ingest/hls/chunk/' + id;
  let map;
  for (const segment of segments) {
    if (segment.map && segment.map !== map) {
      map = segment.map;
      await fv.companionRequest(settings, chunkPath, await readMedia(map, false));
    }
    await fv.companionRequest(settings, chunkPath, await readMedia(segment.url, false));
  }
  return fv.companionRequest(settings, '/api/ingest/hls/finish/' + id, {});
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.action !== 'offscreen-upload' || sender.tab || sender.id !== chrome.runtime.id) return;
  const heartbeat = setInterval(() => {
    chrome.runtime.sendMessage({action: 'clip-heartbeat'}).catch(() => {});
  }, 15000);
  upload(message).then(asset => reply({asset}), error => reply({error: error.message}))
    .finally(() => clearInterval(heartbeat));
  return true;
});
