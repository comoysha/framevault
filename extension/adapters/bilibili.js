(() => {
  const fv = globalThis.FrameVault;
  const api = (path) => fv.request({action: 'bilibili-json', url: 'https://api.bilibili.com' + path}).then(result => {
    if (result.data.code !== 0) throw new Error('Bilibili could not provide subtitles for this video.');
    return result.data.data ?? result.data.result;
  });

  async function subtitleLines() {
    const route = new URL(location.href);
    const video = /^\/video\/(BV[\w]+|av\d+)(?:\/|$)/i.exec(route.pathname)?.[1];
    const episode = /^\/bangumi\/play\/(ep|ss)(\d+)(?:\/|$)/.exec(route.pathname);
    let aid;
    let cid;
    if (video) {
      const info = await api('/x/web-interface/view?' +
        (video.toLowerCase().startsWith('bv') ? 'bvid=' + video : 'aid=' + video.slice(2)));
      aid = info.aid;
      const part = Number(route.searchParams.get('p') || 1);
      cid = info.pages?.find(page => page.page === part)?.cid ?? (part === 1 ? info.cid : undefined);
    } else if (episode) {
      const info = await api('/pgc/view/web/season?' + (episode[1] === 'ep' ? 'ep_id=' : 'season_id=') + episode[2]);
      const episodes = [...(info.episodes ?? []), ...(info.section ?? []).flatMap(section => section.episodes ?? [])];
      const link = document.querySelector('link[rel=canonical]')?.href ?? '';
      const selected = episode[1] === 'ep' ? episode[2] : /\/ep(\d+)/.exec(link)?.[1];
      const match = selected ? episodes.find(item => String(item.id) === selected) : episodes[0];
      aid = match?.aid;
      cid = match?.cid;
    }
    if (!aid || !cid) return [];
    const info = await api('/x/player/wbi/v2?' + new URLSearchParams({aid, cid}));
    if ((info.aid != null && String(info.aid) !== String(aid)) ||
        (info.cid != null && String(info.cid) !== String(cid))) {
      throw new Error('Bilibili returned subtitles for a different video.');
    }
    const tracks = info.subtitle?.subtitles ?? [];
    const track = tracks.find(item => item.lan === 'ai-zh') ?? tracks[0];
    if (!track?.subtitle_url) return [];
    const url = new URL(track.subtitle_url, 'https://www.bilibili.com');
    url.protocol = 'https:';
    const {data} = await fv.request({action: 'bilibili-json', url: url.href});
    return (data.body ?? []).filter(line => Number.isFinite(line.from) && Number.isFinite(line.to) && typeof line.content === 'string');
  }

  fv.bilibili = {
    ...fv.generic,
    site: 'bilibili',
    video: () => document.querySelector('.bpx-player-container video') || fv.generic.video(),
    storyboard: async () => {
      const bvid = /^\/video\/(BV[\w]+)/i.exec(location.pathname)?.[1];
      if (!bvid) return [];
      const view = await api('/x/web-interface/view?bvid=' + bvid);
      const part = Number(new URLSearchParams(location.search).get('p') || 1);
      const cid = view.pages?.find(page => page.page === part)?.cid;
      if (!cid) return [];
      const shot = await api('/x/player/videoshot?' + new URLSearchParams({bvid, cid, index: 1}));
      const {img_x_len: columns, img_y_len: rows, img_x_size: width, img_y_size: height} = shot;
      const count = shot.index?.length;
      if (!count || ![columns, rows, width, height].every(value => Number.isFinite(value) && value > 0)) return [];
      return Array.from({length: Math.min(36, count)}, (_, position) => {
        const index = Math.floor(position * count / Math.min(36, count));
        const perSprite = columns * rows;
        const url = new URL(shot.image[Math.floor(index / perSprite)], location.href);
        if (url.protocol !== 'https:' || !fv.matchesHost(url.hostname, 'hdslb.com')) throw new Error('Unexpected storyboard host.');
        return {time: Number(shot.index[index]),
          sprite: {url: url.href, width, height, columns, rows, col: index % columns, row: Math.floor(index % perSprite / columns)}};
      });
    },
    syncSubtitles: () => {
      if (document.querySelector('.fv-subtitle-toggle') || !/^\/(?:video\/|bangumi\/play\/)/.test(location.pathname)) return;
      const toggle = fv.element('button', 'Subtitles', 'fv-subtitle-toggle');
      const panel = fv.element('aside', '', 'fv-panel fv-subtitle');
      const list = fv.element('div', '', 'fv-subtitle-list');
      const copy = fv.element('button', 'Copy all');
      const dock = fv.element('button', 'Dock left');
      const close = fv.element('button', 'Close');
      const controls = fv.element('div', '', 'fv-controls');
      controls.append(copy, dock, close);
      panel.append(controls, list);
      panel.hidden = true;
      document.body.append(toggle, panel);
      const route = location.href;
      let lines;
      let loading = false;
      let rows = [];
      let active = -1;
      let video;
      const sync = () => {
        if (panel.hidden) return;
        const index = lines?.findIndex(line => video.currentTime >= line.from && video.currentTime < line.to) ?? -1;
        if (index === active) return;
        rows[active]?.removeAttribute('aria-current');
        active = index;
        rows[index]?.setAttribute('aria-current', 'true');
        rows[index]?.scrollIntoView({block: 'nearest'});
      };
      const timer = setInterval(() => {
        if (location.href !== route || !panel.isConnected) {
          clearInterval(timer);
          video?.removeEventListener('timeupdate', sync);
          panel.remove();
          toggle.remove();
          return;
        }
        const current = fv.bilibili.video();
        if (current !== video) {
          video?.removeEventListener('timeupdate', sync);
          video = current;
          video?.addEventListener('timeupdate', sync);
        }
      }, 350);
      toggle.onclick = async () => {
        panel.hidden = !panel.hidden;
        if (panel.hidden || lines || loading) return;
        loading = true;
        list.textContent = 'Loading subtitles…';
        try {
          const result = await subtitleLines();
          if (location.href !== route) return;
          lines = result;
          list.textContent = lines.length ? '' : 'No subtitle track is available.';
          rows = lines.map(line => {
            const row = fv.element('button', '[' + fv.clock(line.from) + '] ' + line.content);
            row.onclick = () => { if (video) video.currentTime = line.from; };
            return row;
          });
          list.append(...rows);
          if (video) sync();
        } catch (error) { list.textContent = error.message; }
        finally { loading = false; }
      };
      copy.onclick = () => fv.copy((lines ?? []).map(line => '[' + fv.clock(line.from) + '] ' + line.content).join('\n'), copy);
      dock.onclick = () => {
        const left = panel.classList.toggle('fv-left');
        dock.textContent = left ? 'Dock right' : 'Dock left';
      };
      close.onclick = () => { panel.hidden = true; };
    }
  };
})();
