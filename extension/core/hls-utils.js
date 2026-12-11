(() => {
  const fv = globalThis.FrameVault ??= {};
  fv.publicMediaUrl = (value, base) => {
    const url = new URL(value, base);
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        url.port || !host.includes('.') || /^\d+(?:\.\d+)+$/.test(host) ||
        /(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid|onion|arpa)$/.test(host)) {
      throw new Error('Media URL is outside the public HTTP(S) policy.');
    }
    url.hash = '';
    return url.href;
  };

  fv.readPlaylist = (text, base) => {
    if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('Expected an HLS playlist.');
    if (/#EXT-X-(?:BYTERANGE|DISCONTINUITY|GAP)\b|#EXT-X-(?:SESSION-)?KEY:(?!METHOD=NONE\s*$)/m.test(text)) {
      throw new Error('This HLS playlist uses unsupported encryption, byte ranges or discontinuities.');
    }
    const segments = [];
    const variants = [];
    let map;
    let duration;
    let time = 0;
    let variant = false;
    for (const line of text.split(/\r?\n/).map(value => value.trim()).filter(Boolean)) {
      if (line.startsWith('#EXT-X-STREAM-INF:')) variant = true;
      else if (line.startsWith('#EXT-X-MAP:')) {
        const match = /\bURI="([^"]+)"/.exec(line);
        if (!match || /\bBYTERANGE=/.test(line)) throw new Error('Unsupported HLS initialization segment.');
        map = fv.publicMediaUrl(match[1], base);
      } else if (line.startsWith('#EXTINF:')) {
        duration = Number(line.slice(8).split(',')[0]);
      } else if (!line.startsWith('#')) {
        const url = fv.publicMediaUrl(line, base);
        if (variant) variants.push(url);
        else if (Number.isFinite(duration) && duration > 0) {
          segments.push({url, map, start: time, end: time + duration});
          time += duration;
        } else throw new Error('Missing HLS segment duration.');
        variant = false;
        duration = undefined;
      }
    }
    return {variants, segments, ended: /^#EXT-X-ENDLIST\s*$/m.test(text)};
  };
})();
