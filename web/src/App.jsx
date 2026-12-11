import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, jumpUrl } from './api.js';

const timeZone = 'Asia/Shanghai';
const dayFormat = new Intl.DateTimeFormat('en', {
  timeZone, dateStyle: 'long',
});
const typeLabels = { frame: 'Frame', cover: 'Cover', clip: 'Clip' };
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

function AssetCard({ asset, onPreview, onEdit }) {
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
        <button onClick={() => onEdit(asset)} aria-label={`Edit ${title}`}>Edit</button>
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
      {error && <p role="alert">{error}</p>}
      <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
    </form>
  </Modal>;
}

export default function App() {
  const [token, setToken] = useState(() => sessionStorage.getItem('framevault-token') ?? '');
  const [draft, setDraft] = useState(token);
  const [status, setStatus] = useState('Checking');
  const [assets, setAssets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState({});
  const [view, setView] = useState('grid');
  const [preview, setPreview] = useState(null);
  const [editing, setEditing] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setStatus('Checking');
    setLoading(true);
    setError('');
    api.health(signal)
      .then(() => { if (!signal.aborted) setStatus('Connected'); })
      .catch(() => { if (!signal.aborted) setStatus('Offline'); });
    api.assets(token, signal)
      .then((items) => { if (!signal.aborted) setAssets(items); })
      .catch((err) => {
        if (!signal.aborted) {
          setAssets([]);
          setError(err.message);
        }
      })
      .finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [token, refresh]);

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

  function pair(event) {
    event.preventDefault();
    sessionStorage.setItem('framevault-token', draft.trim());
    setToken(draft.trim());
    setRefresh((value) => value + 1);
  }

  return <>
    <header className="topbar">
      <div className="brand"><span aria-hidden="true" className="logo">◫</span> FrameVault</div>
      <div className="connection">
        <span className={`status ${status.toLowerCase()}`} role="status"><span />{status}</span>
        <details className="pairing">
          <summary>Pairing token</summary>
          <form className="form" onSubmit={pair}>
            <p>Enter the pairing token provided by your Local Companion.</p>
            <label>Pairing token<input type="password" value={draft} onChange={(e) => setDraft(e.target.value)} autoComplete="off" /></label>
            <button className="primary">Apply token</button>
          </form>
        </details>
      </div>
    </header>
    <main>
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
              {items.map((asset) => <AssetCard key={asset.id} asset={asset} onPreview={setPreview} onEdit={setEditing} />)}
            </div>
          </section>)}
        </>}
    </main>
    {preview && <Modal title={titleOf(preview)} onClose={() => setPreview(null)}>
      <video className="preview" src={api.media(preview.id)} controls autoPlay playsInline />
    </Modal>}
    {editing && <Editor asset={editing} onClose={() => setEditing(null)} onSave={save} />}
  </>;
}
