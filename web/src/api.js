async function request(path, { token, method = 'GET', body, signal } = {}) {
  const headers = {};
  if (token) headers['X-FrameVault-Token'] = token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`/api${path}`, {
    method, headers, signal, body: JSON.stringify(body),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    if (response.status === 401 || response.status === 403) {
      throw new Error(payload?.error || 'Check your pairing token and try again.');
    }
    throw new Error(payload?.error || `Companion request failed (${response.status}).`);
  }
  return response.status === 204 ? null : response.json();
}

const assetPath = (id) => `/assets/${encodeURIComponent(id)}`;

export const api = {
  health: (signal) => request('/health', { signal }),
  pairingStatus: (signal) => request('/pairing/status', { signal }),
  regenerateToken: () => request('/pairing/regenerate', { method: 'POST' }),
  async assets(token, signal) {
    const payload = await request('/assets', { token, signal });
    return Array.isArray(payload) ? payload : payload.assets;
  },
  addTag: (id, tag, token) => request(`${assetPath(id)}/tags`, {
    method: 'POST', token, body: { tag },
  }),
  removeTag: (id, tag, token) => request(`${assetPath(id)}/tags/${encodeURIComponent(tag)}`, {
    method: 'DELETE', token,
  }),
  folder: (id, folder, token) => request(assetPath(id), {
    method: 'PATCH', token, body: { folder },
  }),
  remove: (id, token) => request(assetPath(id), {
    method: 'DELETE', token,
  }),
  media: (id) => `/api/media/${encodeURIComponent(id)}`,
  thumb: (id) => `/api/thumb/${encodeURIComponent(id)}`,
};

export function jumpUrl(source, timestamp) {
  try {
    const url = new URL(source);
    if (!['https:', 'http:'].includes(url.protocol)) return null;
    const seconds = Number(timestamp);
    const time = String(Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0);
    if (url.hash && !/^#t=/.test(url.hash)) {
      url.searchParams.set('t', time);
    } else {
      url.searchParams.delete('t');
      url.hash = `t=${time}`;
    }
    return url.href;
  } catch {
    return null;
  }
}
