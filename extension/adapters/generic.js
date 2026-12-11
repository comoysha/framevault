(() => {
  const fv = globalThis.FrameVault ??= {};
  fv.generic = {
    site: 'generic',
    video: () => [...document.querySelectorAll('video')]
      .sort((a, b) => (b.clientWidth * b.clientHeight) - (a.clientWidth * a.clientHeight))[0],
    title: () => document.querySelector('meta[property="og:title"]')?.content || document.title,
    cover: (video) => video?.poster || document.querySelector('meta[property="og:image"]')?.content
  };
})();
