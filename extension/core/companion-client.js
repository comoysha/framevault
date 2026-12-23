(() => {
  const fv = globalThis.FrameVault ??= {};

  function parsePort(settings) {
    const port = Number(settings?.companionPort ?? 53320);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return port;
  }

  fv.companionRequest = async (settings, path, body) => {
    const port = parsePort(settings);
    if (port === null) throw new Error('Invalid Companion port.');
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
      const error = new Error('Companion returned HTTP ' + response.status + '. ' + reason);
      error.status = response.status;
      if (response.status === 401) error.unauthorized = true;
      throw error;
    }
    return response.json();
  };

  fv.checkCompanionStatus = async (settings = {}) => {
    const port = parsePort(settings);
    if (port === null) return { state: 'offline', port: settings?.companionPort ?? 53320 };
    const base = 'http://127.0.0.1:' + port;
    try {
      const health = await fetch(base + '/api/health', {
        method: 'GET',
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(2500)
      });
      if (!health.ok) return { state: 'offline', port };
      const healthPayload = await health.json().catch(() => null);
      if (healthPayload?.ok !== true) return { state: 'offline', port };
    } catch {
      return { state: 'offline', port };
    }
    const token = typeof settings?.companionToken === 'string' ? settings.companionToken.trim() : '';
    if (!token) return { state: 'needs-pairing', reason: 'missing', port };
    try {
      const verify = await fetch(base + '/api/pairing/verify', {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(2500),
        headers: {
          'Content-Type': 'application/json',
          'X-FrameVault-Token': token
        },
        body: '{}'
      });
      if (verify.ok) return { state: 'connected', port };
      if (verify.status === 401 || verify.status === 403) {
        return { state: 'needs-pairing', reason: 'invalid', port };
      }
      return { state: 'offline', port };
    } catch {
      return { state: 'offline', port };
    }
  };
})();
