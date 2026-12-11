(() => {
  const fv = globalThis.FrameVault;
  fv.youtube = {
    ...fv.generic,
    site: 'youtube',
    video: () => document.querySelector('video.html5-main-video') || fv.generic.video(),
    cover: (video) => {
      const id = new URLSearchParams(location.search).get('v') ?? /^\/(?:shorts|live|embed)\/([^/]+)/.exec(location.pathname)?.[1];
      return document.querySelector('meta[property="og:image"]')?.content ||
        (/^[\w-]{11}$/.test(id || '') ? 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg' : fv.generic.cover(video));
    },
    storyboard: async () => {
      const id = new URLSearchParams(location.search).get('v');
      if (!id) return [];
      for (const script of document.scripts) {
        const start = script.textContent.indexOf('ytInitialPlayerResponse = {');
        if (start < 0) continue;
        const spec = /"playerStoryboardSpecRenderer"\s*:\s*\{\s*"spec"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(script.textContent.slice(start));
        const videoId = /"videoDetails"\s*:\s*\{\s*"videoId"\s*:\s*"([^"]+)"/.exec(script.textContent.slice(start));
        if (!spec || videoId?.[1] !== id) continue;
        const [template, ...levels] = JSON.parse(spec[1]).split('|');
        for (let level = levels.length - 1; level >= 0; level -= 1) {
          const [width, height, count, columns, rows, interval] = levels[level].split('#').slice(0, 6).map(Number);
          const [, , , , , , name, signature] = levels[level].split('#');
          if (![width, height, count, columns, rows, interval].every(value => Number.isFinite(value) && value > 0)) continue;
          return Array.from({length: Math.min(36, count)}, (_, position) => {
            const index = Math.floor(position * count / Math.min(36, count));
            const perSprite = columns * rows;
            const url = new URL(template.replace('$L', String(level))
              .replace('$N', (name || 'M$M').replace('$M', String(Math.floor(index / perSprite)))));
            if (signature) url.searchParams.set('sigh', signature);
            if (url.protocol !== 'https:' || !fv.matchesHost(url.hostname, 'ytimg.com')) throw new Error('Unexpected storyboard host.');
            return {time: index * interval / 1000,
              sprite: {url: url.href, width, height, columns, rows, col: index % columns, row: Math.floor(index % perSprite / columns)}};
          });
        }
      }
      return [];
    },
    syncSubtitles: () => {
      for (const panel of document.querySelectorAll('ytd-transcript-search-panel-renderer, yt-transcript-view-model')) {
        if (panel.querySelector('.fv-transcript-copy')) continue;
        const button = fv.element('button', 'Copy Full Transcript', 'fv-transcript-copy');
        button.onclick = () => {
          const lines = [...panel.querySelectorAll('ytd-transcript-segment-renderer, transcript-segment-view-model')]
            .map(segment => {
              const timestamp = segment.querySelector('.segment-timestamp, #segment-timestamp, [class*="timestamp"]')?.textContent.trim();
              const text = segment.querySelector('.segment-text, #segment-text, [class*="segment-text"], yt-formatted-string')?.textContent.trim().replace(/\s+/g, ' ');
              return text && (timestamp ? '[' + timestamp + '] ' + text : text);
            }).filter(Boolean);
          return fv.copy(lines.join('\n'), button);
        };
        (panel.querySelector('#header, #title') || panel).prepend(button);
      }
    }
  };
})();
