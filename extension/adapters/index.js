(() => {
  const fv = globalThis.FrameVault;
  fv.selectAdapter = (rules) => {
    const host = location.hostname;
    const standard = fv.matchesHost(host, 'youtube.com') ? fv.youtube
      : fv.matchesHost(host, 'bilibili.com') ? fv.bilibili : fv.generic;
    const rule = [...rules].sort((a, b) => b.hostname.length - a.hostname.length)
      .find(entry => fv.matchesHost(host, entry.hostname));
    if (!rule) return standard;
    const select = (selector) => selector ? document.querySelector(selector) : null;
    return {
      ...standard,
      site: rule.name || (standard === fv.generic ? rule.hostname : standard.site),
      video: () => {
        const video = select(rule.videoSelector);
        return video instanceof HTMLVideoElement ? video : standard.video();
      },
      title: () => {
        const node = select(rule.titleSelector);
        return node?.content || node?.textContent?.trim() || standard.title();
      },
      cover: (video) => {
        const node = select(rule.coverSelector);
        return node?.content || node?.currentSrc || node?.src || node?.poster || standard.cover(video);
      }
    };
  };
})();
