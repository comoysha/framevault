(() => {
  const seen = new Set();
  const report = (value) => {
    try {
      const url = new URL(value, location.href);
      if (!/^https?:$/.test(url.protocol) || !/\.m3u8$/i.test(url.pathname) || seen.has(url.href)) return;
      if (seen.size >= 32) seen.delete(seen.values().next().value);
      seen.add(url.href);
    } catch {}
  };
  if (typeof PerformanceObserver === 'function') {
    new PerformanceObserver(list => list.getEntries().forEach(entry => report(entry.name)))
      .observe({type: 'resource', buffered: true});
  }
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.type !== 'framevault:scan') return;
    document.querySelectorAll('video, video source').forEach(node => report(node.currentSrc || node.src));
    window.postMessage({type: 'framevault:media', urls: [...seen]}, location.origin);
  });
})();
