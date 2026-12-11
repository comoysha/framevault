(() => {
  const fv = globalThis.FrameVault ??= {};
  fv.companionRequest = async (settings, path, body) => {
    const port = Number(settings.companionPort ?? 53320);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid Companion port.');
    const binary = body instanceof ArrayBuffer;
    let response;
    try {
      response = await fetch('http://127.0.0.1:' + port + path, {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(path.includes('/finish/') ? 120000 : 15000),
        headers: {
          'Content-Type': binary ? 'application/octet-stream' : 'application/json',
          'X-FrameVault-Token': settings.companionToken || ''
        },
        body: binary ? body : JSON.stringify(body)
      });
    } catch {
      const error = new Error('Companion is unreachable or did not respond.');
      error.unreachable = true;
      throw error;
    }
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      const detail = [payload?.error, payload?.message].find(value => typeof value === 'string' && value.trim());
      const reason = detail ?? 'Check pairing and server status.';
      throw new Error('Companion returned HTTP ' + response.status + '. ' + reason);
    }
    return response.json();
  };
})();
