(() => {
  const fv = globalThis.FrameVault ??= {};
  function parseTime(value) {
    if (typeof value !== 'string') return null;
    let seconds;
    if (/^\d+(?:\.\d+)?$/.test(value)) seconds = Number(value);
    else if (/^(?:\d+:)?\d{1,2}:[0-5]\d(?:\.\d+)?$/.test(value)) {
      seconds = value.split(':').reduce((total, part) => total * 60 + Number(part), 0);
    } else {
      const units = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/i.exec(value);
      if (!units || !value) return null;
      seconds = Number(units[1] || 0) * 3600 + Number(units[2] || 0) * 60 + Number(units[3] || 0);
    }
    return Number.isFinite(seconds) ? seconds : null;
  }

  fv.parseTimestamp = (url) => {
    const {searchParams, hash} = new URL(url);
    const params = new URLSearchParams(hash.slice(1));
    return parseTime(params.get('fv_t')) ?? parseTime(params.get('t')) ?? parseTime(searchParams.get('t'));
  };
})();
