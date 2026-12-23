import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, jumpUrl } from './api.js';

const timeZone = 'Asia/Shanghai';
const dayFormat = new Intl.DateTimeFormat('en', {
  timeZone, dateStyle: 'long',
});
const typeLabels = { frame: 'Frame', cover: 'Cover', clip: 'Clip' };
const statusLabels = {
  checking: 'Checking',
  offline: 'Offline',
  waiting: 'Waiting for extension',
  connected: 'Extension connected',
};
const filters = [
  { key: 'site', label: 'Source', all: 'All sources' },
  { key: 'type', label: 'Type', all: 'All types' },
  { key: 'folder', label: 'Folder', all: 'All folders' },
  { key: 'tags', label: 'Tag', all: 'All tags' },
];

function titleOf(asset) {
  return asset.title?.trim() || 'Untitled capture';
}

function duration(value) {
  const time = Math.max(0, Math.floor(Number(value) || 0));
  const minutes = Math.floor(time / 60);
  return `${minutes}:${String(time % 60).padStart(2, '0')}`;
}

function capturedAt(asset) {
  const value = asset.created_at ?? asset.captured_at;
  if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
  return Date.parse(typeof value === 'string' && value.includes(' ') ? value.replace(' ', 'T') + 'Z' : value);
}

async function copyTokenText(text, inputRef) {
  if (!text) return false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  const input = inputRef?.current;
  if (!input) return false;
  const previousType = input.type;
  try {
    input.type = 'text';
    input.focus();
    input.select();
    input.setSelectionRange(0, text.length);
    return Boolean(document.execCommand?.('copy'));
  } catch {
    return false;
  } finally {
    input.type = previousType;
  }
}

function TokenCopyControl({ token, inputId, compact = false }) {
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState('');
  const inputRef = useRef(null);
  const timerRef = useRef(null);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  useEffect(() => {
    setCopied(false);
    setCopyError('');
  }, [token]);

  async function copy() {
    setCopyError('');
    const ok = await copyTokenText(token, inputRef);
    if (ok) {
      setCopied(true);
      clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 2000);
    } else {
      setRevealed(true);
      setCopyError('Copy failed — select the token and copy it manually.');
      requestAnimationFrame(() => inputRef.current?.select());
    }
  }

  return <div className={compact ? 'token-control compact' : 'token-control'}>
    <div className="token-row">
      <input
        id={inputId}
        ref={inputRef}
        className="token-field"
        type={revealed ? 'text' : 'password'}
        value={token}
        readOnly
        aria-label="Pairing token"
        onFocus={(e) => revealed && e.target.select()}
      />
      <button type="button" onClick={() => setRevealed((value) => !value)} aria-pressed={revealed}>
        {revealed ? 'Hide' : 'Show'}
      </button>
      <button type="button" className="primary" onClick={copy} disabled={!token}>
        {copied ? 'Copied ✓' : 'Copy pairing token'}
      </button>
    </div>
    {copyError && <p className="error-text" role="alert">{copyError}</p>}
  </div>;
}

function AssetCard({ asset, onPreview, onEdit, onDelete }) {
  const [image, setImage] = useState(() => api.thumb(asset.id));
  const title = titleOf(asset);
  const source = jumpUrl(asset.source_url, asset.clip_start_sec ?? asset.timestamp_sec);
  const clip = asset.type === 'clip';
  const artwork = <>
    {image && <img src={image} alt="" loading="lazy" onError={() =>
      setImage(image === api.thumb(asset.id) && !clip ? api.media(asset.id) : null)
    } />}
    <span className="kind">{typeLabels[asset.type] ?? asset.type}</span>
    <span className="timecode">{duration(asset.timestamp_sec)}</span>
    {clip && <span className="play" aria-hidden="true">▶</span>}
  </>;
  return <article className="card">
    {clip
      ? <button className="artwork" aria-label={`Preview ${title}`} onClick={() => onPreview(asset)}>{artwork}</button>
      : <div className="artwork">{artwork}</div>}
    <div className="card-body">
      <h3>{title}</h3>
      <p className="metadata">{[asset.site, asset.folder].filter(Boolean).join(' / ')}</p>
      {!!asset.tags?.length && <ul className="tags" aria-label="Tags">
        {asset.tags.map((tag) => <li key={tag}>{tag}</li>)}
      </ul>}
      <div className="actions">
        {source
          ? <a className="jump" href={source} target="_blank" rel="noopener noreferrer">Jump back ↗</a>
          : <span className="metadata">Source unavailable</span>}
        <div className="action-buttons">
          <button onClick={() => onEdit(asset)} aria-label={`Edit ${title}`}>Edit</button>
          <button className="danger" onClick={() => onDelete(asset)} aria-label={`Delete ${title}`}>Delete</button>
        </div>
      </div>
    </div>
  </article>;
}

function Modal({ title, onClose, children }) {
  const dialog = useRef(null);
  useEffect(() => {
    dialog.current.showModal();
  }, []);
  return <dialog ref={dialog} aria-labelledby="dialog-title" onCancel={onClose} onClose={onClose}>
    <div className="dialog-head">
      <h2 id="dialog-title">{title}</h2>
      <button onClick={onClose} aria-label="Close dialog">✕</button>
    </div>
    {children}
  </dialog>;
}

function Editor({ asset, onClose, onSave }) {
  const [folder, setFolder] = useState(asset.folder ?? '');
  const [tags, setTags] = useState((asset.tags ?? []).join(', '));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onSave(asset.id, folder.trim(), [...new Set(tags.split(',').map((tag) => tag.trim()).filter(Boolean))]);
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return <Modal title={`Edit ${titleOf(asset)}`} onClose={onClose}>
    <form className="form" onSubmit={submit}>
      <label>Folder / Collection<input value={folder} onChange={(e) => setFolder(e.target.value)} /></label>
      <label>Tags <span className="metadata">(comma-separated)</span>
        <input value={tags} onChange={(e) => setTags(e.target.value)} />
      </label>
      {error && <p className="error-text" role="alert">{error}</p>}
      <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
    </form>
  </Modal>;
}

function ConfirmDelete({ asset, onClose, onConfirm }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function remove() {
    setBusy(true);
    setError('');
    try {
      await onConfirm(asset.id);
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return <Modal title={`Delete ${titleOf(asset)}?`} onClose={onClose}>
    <div className="form">
      <p className="confirm-copy">
        This will permanently delete this capture from your local library along with its original file and thumbnail on disk.
      </p>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="button" className="danger-solid" onClick={remove} disabled={busy}>
          {busy ? 'Deleting…' : 'Delete capture'}
        </button>
      </div>
    </div>
  </Modal>;
}

export default function App() {
  const [token, setToken] = useState('');
  const [canRegenerate, setCanRegenerate] = useState(false);
  const [status, setStatus] = useState('checking');
  const [assets, setAssets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [pairingMessage, setPairingMessage] = useState('');
  const [pairingError, setPairingError] = useState('');
  const [regenerating, setRegenerating] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState({});
  const [view, setView] = useState('grid');
  const [preview, setPreview] = useState(null);
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);

  const syncPairing = useCallback(async (signal) => {
    try {
      await api.health(signal);
      const info = await api.pairingStatus(signal);
      if (signal?.aborted) return;
      setToken(info.token ?? '');
      setCanRegenerate(Boolean(info.canRegenerate));
      setStatus(info.paired ? 'connected' : 'waiting');
      if (info.paired) {
        setPairingMessage('');
        setPairingError('');
      }
    } catch {
      if (!signal?.aborted) setStatus('offline');
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError('');
    syncPairing(signal);
    api.assets('', signal)
      .then((items) => { if (!signal.aborted) setAssets(items); })
      .catch((err) => {
        if (!signal.aborted) {
          setAssets([]);
          setError(err.message);
        }
      })
      .finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [refresh, syncPairing]);

  useEffect(() => {
    const controller = new AbortController();
    const onFocus = () => syncPairing(controller.signal);
    window.addEventListener('focus', onFocus);
    let timer = null;
    if (status === 'waiting' || status === 'offline') {
      timer = setInterval(() => syncPairing(controller.signal), 2000);
    }
    return () => {
      controller.abort();
      window.removeEventListener('focus', onFocus);
      if (timer) clearInterval(timer);
    };
  }, [status, syncPairing]);

  const choices = useMemo(() => Object.fromEntries(filters.map(({ key }) => [
    key, [...new Set(assets.flatMap((asset) => asset[key] ?? []).filter(Boolean))].sort(),
  ])), [assets]);

  const groups = useMemo(() => {
    const visible = assets.filter((asset) =>
      titleOf(asset).toLowerCase().includes(query.trim().toLowerCase()) &&
      filters.every(({ key }) => !selection[key] || (key === 'tags'
        ? asset.tags?.includes(selection[key])
        : asset[key] === selection[key])),
    ).sort((a, b) => (capturedAt(b) || 0) - (capturedAt(a) || 0));

    const timeline = new Map();
    for (const asset of visible) {
      const captured = capturedAt(asset);
      const day = view === 'grid' ? '' : Number.isFinite(captured) ? dayFormat.format(captured) : 'Undated';
      if (!timeline.has(day)) timeline.set(day, []);
      timeline.get(day).push(asset);
    }
    return { timeline, count: visible.length };
  }, [assets, query, selection, view]);

  async function save(id, folder, tags) {
    const asset = assets.find((item) => item.id === id);
    const update = (changes) => setAssets((items) => items.map((item) =>
      item.id === id ? { ...item, ...changes } : item,
    ));
    if (folder !== (asset.folder ?? '')) {
      await api.folder(id, folder, token);
      update({ folder });
    }
    for (const tag of tags) {
      if (!asset.tags?.includes(tag)) {
        const saved = await api.addTag(id, tag, token);
        update({ tags: saved.tags });
      }
    }
    for (const tag of asset.tags ?? []) {
      if (!tags.includes(tag)) {
        const saved = await api.removeTag(id, tag, token);
        update({ tags: saved.tags });
      }
    }
  }

  async function removeAsset(id) {
    await api.remove(id, token);
    setAssets((items) => items.filter((item) => item.id !== id));
  }

  async function regenerate() {
    setRegenerating(true);
    setPairingError('');
    setPairingMessage('');
    try {
      const info = await api.regenerateToken();
      setToken(info.token);
      setStatus(info.paired ? 'connected' : 'waiting');
      setPairingMessage('New pairing token generated. Copy and paste it into the extension.');
    } catch (err) {
      setPairingError(err.message);
    } finally {
      setRegenerating(false);
    }
  }

  return <>
    <header className="topbar">
      <div className="brand"><span aria-hidden="true" className="logo">◫</span> FrameVault</div>
      <div className="connection">
        <span className={`status ${status}`} role="status"><span />{statusLabels[status]}</span>
        {status === 'connected' && <details className="pairing">
          <summary>Pairing</summary>
          <div className="pairing-panel">
            <p>Copy this pairing token to connect another browser or profile.</p>
            <TokenCopyControl token={token} inputId="pairing-token-menu" compact />
          </div>
        </details>}
      </div>
    </header>
    <main>
      {status === 'waiting' && <section className="pairing-banner" aria-label="Connect browser extension">
        <div className="pairing-banner-head">
          <div>
            <h2>Pair your browser extension</h2>
            <p className="metadata">Complete these two quick steps to send captures directly into your local library.</p>
          </div>
          {canRegenerate && <button type="button" onClick={regenerate} disabled={regenerating}>
            {regenerating ? 'Regenerating…' : 'Regenerate token'}
          </button>}
        </div>
        <ol className="pairing-steps">
          <li>
            <strong>Step 1:</strong> Copy your pairing token
            <TokenCopyControl token={token} inputId="pairing-token-banner" />
          </li>
          <li>
            <strong>Step 2:</strong> Click the FrameVault extension icon in your browser toolbar, paste the token, and connect.
          </li>
        </ol>
        {pairingMessage && <p className="pairing-note" role="status">{pairingMessage}</p>}
        {pairingError && <p className="error-text" role="alert">{pairingError}</p>}
      </section>}
      <div className="title-row">
        <h1>Visual Library</h1>
        <div className="switch" role="group" aria-label="Library view">
          <button aria-pressed={view === 'grid'} onClick={() => setView('grid')}>Grid</button>
          <button aria-pressed={view === 'timeline'} onClick={() => setView('timeline')}>Timeline</button>
        </div>
      </div>
      <div className="filters">
        <label className="search">Search<input type="search" placeholder="Search by title" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
        {filters.map(({ key, label, all }) => <label key={key}>{label}
          <select value={selection[key] ?? ''} onChange={(e) => setSelection({ ...selection, [key]: e.target.value })}>
            <option value="">{all}</option>
            {choices[key].map((value) => <option key={value} value={value}>{key === 'type' ? typeLabels[value] ?? value : value}</option>)}
          </select>
        </label>)}
      </div>
      {loading ? <p role="status">Loading captures…</p> : error
        ? <div className="empty"><p role="alert">{error}</p><button onClick={() => setRefresh((value) => value + 1)}>Retry</button></div>
        : <>
          <p className="result-count" role="status">{groups.count} {groups.count === 1 ? 'capture' : 'captures'}</p>
          {!groups.count && <div className="empty">
            {assets.length ? 'No captures match these filters.' : 'Captures from the extension will appear here.'}
          </div>}
          {[...groups.timeline].map(([day, items]) => <section key={day} className="capture-section">
            {day && <h2>{day} <small>UTC+8</small></h2>}
            <div className="grid">
              {items.map((asset) => <AssetCard key={asset.id} asset={asset} onPreview={setPreview} onEdit={setEditing} onDelete={setDeleting} />)}
            </div>
          </section>)}
        </>}
    </main>
    {preview && <Modal title={titleOf(preview)} onClose={() => setPreview(null)}>
      <video className="preview" src={api.media(preview.id)} controls autoPlay playsInline />
    </Modal>}
    {editing && <Editor asset={editing} onClose={() => setEditing(null)} onSave={save} />}
    {deleting && <ConfirmDelete asset={deleting} onClose={() => setDeleting(null)} onConfirm={removeAsset} />}
  </>;
}
