(() => {
  const fv = globalThis.FrameVault;
  let rules = [];
  const applyRules = (value) => {
    try { rules = fv.validateSiteRules(value ?? []); } catch { rules = []; }
  };
  chrome.storage.local.get('siteRules').then(({siteRules}) => applyRules(siteRules));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.siteRules) applyRules(changes.siteRules.newValue);
  });

  let route;
  let sought = false;
  let storyboardBusy = false;
  let pageSources = [];
  window.addEventListener('message', (event) => {
    if (event.source === window && event.origin === location.origin && event.data?.type === 'framevault:media' &&
        Array.isArray(event.data.urls)) {
      pageSources = event.data.urls.slice(0, 32).filter(url => typeof url === 'string' && url.length <= 8192);
    }
  });

  function syncPage() {
    if (route !== location.href) {
      route = location.href;
      sought = false;
      pageSources = [];
      document.querySelector('.fv-tools')?.remove();
    }
    const adapter = fv.selectAdapter(rules);
    const video = adapter.video();
    const time = fv.parseTimestamp(route);
    if (!sought && video?.readyState >= 1 && time !== null) {
      try {
        video.currentTime = Number.isFinite(video.duration) ? Math.min(time, video.duration) : time;
        sought = true;
      } catch {}
    }
    adapter.syncSubtitles?.();
  }
  const timer = setInterval(() => {
    if (!chrome.runtime.id) clearInterval(timer);
    else syncPage();
  }, 450);
  syncPage();

  let toastTimeout;
  function toast(text) {
    document.querySelector('.fv-toast')?.remove();
    const status = fv.element('div', text, 'fv-toast');
    status.setAttribute('role', 'status');
    document.body.append(status);
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => status.remove(), 3000);
  }

  async function capture(type, adapter, video, metadata) {
    if (storyboardBusy) throw new Error('Wait for the storyboard to finish.');
    let dataUrl;
    let url;
    if (type === 'frame') dataUrl = fv.frameData(video);
    else {
      const cover = adapter.cover(video);
      if (!cover) throw new Error('No cover image was found.');
      url = new URL(cover, location.href).href;
      if (url.startsWith('data:')) dataUrl = url;
      else {
        // Page-origin fetch preserves access to local fixtures and authenticated posters.
        try {
          const target = new URL(url);
          if (target.origin === location.origin || target.protocol === 'blob:') {
            const response = await fetch(url, {signal: AbortSignal.timeout(5000)});
            if (response.ok) {
              const blob = await response.blob();
              if (blob.size <= 12_000_000) dataUrl = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = reject;
                reader.readAsDataURL(blob);
              });
            }
          }
        } catch {}
      }
    }
    const result = await fv.request({action: 'save-image', ...metadata, type, dataUrl, url});
    toast(result.destination === 'library' ? 'Saved to FrameVault' : 'Saved to Downloads');
    return result;
  }

  function showTools(video, metadata, adapter) {
    document.querySelector('.fv-tools')?.remove();
    const panel = fv.element('aside', '', 'fv-panel fv-tools');
    const controls = fv.element('div', '', 'fv-controls');
    const build = fv.element('button', 'Build storyboard');
    const close = fv.element('button', 'Close');
    const grid = fv.element('div', '', 'fv-grid');
    const status = fv.element('div');
    status.setAttribute('role', 'status');
    controls.append(build, close);
    const clipForm = fv.element('form', '', 'fv-controls');
    const sources = fv.element('select');
    sources.setAttribute('aria-label', 'HLS source');
    const start = fv.element('input');
    const end = fv.element('input');
    for (const [index, input] of [start, end].entries()) {
      input.type = 'number';
      input.min = '0';
      input.step = '0.1';
      input.required = true;
      input.value = String(Math.floor(video.currentTime) + (index ? 15 : 0));
      input.setAttribute('aria-label', index ? 'End seconds' : 'Start seconds');
    }
    const exportClip = fv.element('button', 'Export clip');
    exportClip.type = 'submit';
    const startLabel = fv.element('label', 'Start (s) ');
    startLabel.append(start);
    const endLabel = fv.element('label', 'End (s) ');
    endLabel.append(end);
    clipForm.append(sources, startLabel, endLabel, exportClip);
    clipForm.hidden = true;
    panel.append(controls, clipForm, status, grid);
    document.body.append(panel);
    window.postMessage({type: 'framevault:scan'}, location.origin);
    setTimeout(async () => {
      try {
        const {urls} = await fv.request({action: 'list-hls'});
        for (const url of new Set([...pageSources].reverse().concat(urls))) {
          const option = fv.element('option', new URL(url).hostname + ' · ' + (sources.length + 1));
          option.value = url;
          sources.append(option);
        }
        clipForm.hidden = !sources.length;
      } catch {}
    }, 150);
    close.onclick = () => panel.remove();
    build.onclick = async () => {
      if (storyboardBusy) return;
      build.disabled = storyboardBusy = true;
      status.textContent = 'Sampling video frames…';
      try {
        const preview = await adapter.storyboard?.().catch(() => null);
        const frames = preview?.length ? preview : await fv.buildStoryboard(video);
        grid.replaceChildren(...frames.map(({time, image, sprite}) => {
          const button = fv.element('button');
          const thumb = sprite ? fv.element('span', '', 'fv-sprite') : fv.element('img');
          if (sprite) {
            thumb.style.aspectRatio = sprite.width + '/' + sprite.height;
            thumb.style.backgroundImage = 'url(' + JSON.stringify(sprite.url) + ')';
            thumb.style.backgroundSize = (sprite.columns * 100) + '% ' + (sprite.rows * 100) + '%';
            thumb.style.backgroundPosition = (sprite.col * 100 / Math.max(1, sprite.columns - 1)) +
              '% ' + (sprite.row * 100 / Math.max(1, sprite.rows - 1)) + '%';
          } else {
            thumb.src = image;
            thumb.alt = '';
          }
          button.append(thumb, fv.element('span', fv.clock(time)));
          button.onclick = () => { if (!storyboardBusy) video.currentTime = time; };
          return button;
        }));
        status.textContent = '';
      } catch (error) { status.textContent = error.message; }
      finally { build.disabled = storyboardBusy = false; }
    };
    clipForm.onsubmit = async (event) => {
      event.preventDefault();
      exportClip.disabled = true;
      status.textContent = 'Exporting clip…';
      try {
        await fv.request({action: 'start-clip', ...metadata, url: sources.value,
          clipStartSec: start.valueAsNumber, clipEndSec: end.valueAsNumber});
        status.textContent = 'Clip saved to FrameVault.';
      } catch (error) { status.textContent = error.message; }
      finally { exportClip.disabled = false; }
    };
  }

  async function command(name) {
    const adapter = fv.selectAdapter(rules);
    const video = adapter.video();
    const metadata = {site: adapter.site, title: adapter.title(), timestampSec: video?.currentTime};
    if (name === 'tools') {
      if (!video) throw new Error('No HTML5 video was found.');
      showTools(video, metadata, adapter);
      return {opened: true};
    }
    if (name === 'capture-frame' || name === 'capture-cover') return capture(name.slice(8), adapter, video, metadata);
    throw new Error('Unknown FrameVault command.');
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message.action !== 'page-command' || sender.id !== chrome.runtime.id) return;
    command(message.command).then(reply, error => {
      if (message.quiet !== true) toast(error.message);
      reply({error: error.message});
    });
    return true;
  });
})();
