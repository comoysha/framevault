import Database from 'better-sqlite3';

export function openDb(filename) {
  const db = new Database(filename);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS assets (
      id TEXT PRIMARY KEY, type TEXT NOT NULL CHECK(type IN ('frame', 'cover', 'clip')),
      site TEXT NOT NULL, source_url TEXT, title TEXT NOT NULL DEFAULT '',
      timestamp_sec REAL, clip_start_sec REAL, clip_end_sec REAL,
      file_path TEXT NOT NULL, thumb_path TEXT, width INTEGER, height INTEGER,
      duration_sec REAL, folder TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS tags (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS asset_tags (
      asset_id TEXT REFERENCES assets(id) ON DELETE CASCADE,
      tag_id INTEGER REFERENCES tags(id) ON DELETE CASCADE,
      PRIMARY KEY (asset_id, tag_id)
    );
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
  const select = `SELECT assets.*, (SELECT json_group_array(name) FROM (
    SELECT tags.name FROM asset_tags JOIN tags ON tags.id = asset_tags.tag_id
    WHERE asset_id = assets.id ORDER BY tags.name
  )) AS tags FROM assets`;
  const decode = row => row && { ...row, tags: JSON.parse(row.tags) };
  const get = id => decode(db.prepare(select + ' WHERE id = ?').get(id));
  const columns = ['id', 'type', 'site', 'source_url', 'title', 'timestamp_sec',
    'clip_start_sec', 'clip_end_sec', 'file_path', 'thumb_path', 'width', 'height',
    'duration_sec', 'folder'];
  const insert = db.prepare('INSERT INTO assets (' + columns.join(', ') +
    ') VALUES (' + columns.map(() => '?').join(', ') + ')');
  return {
    close: () => db.close(),
    get,
    create(asset) {
      insert.run(...columns.map(key => asset[key] ?? (['title', 'folder'].includes(key) ? '' : null)));
      return get(asset.id);
    },
    list(filters = {}) {
      const where = [];
      const params = [];
      for (const key of ['site', 'type', 'folder']) {
        if (filters[key] === undefined) continue;
        where.push(key + ' = ?');
        params.push(filters[key]);
      }
      if (filters.tag !== undefined) {
        where.push('EXISTS (SELECT 1 FROM asset_tags JOIN tags ON tags.id = tag_id WHERE asset_id = assets.id AND name = ?)');
        params.push(filters.tag);
      }
      if (filters.q !== undefined) {
        where.push("instr(lower(title || ' ' || site || ' ' || coalesce(source_url, '')), lower(?)) > 0");
        params.push(filters.q);
      }
      const clause = where.length ? ' WHERE ' + where.join(' AND ') : '';
      return db.prepare(select + clause + ' ORDER BY created_at DESC, rowid DESC').all(...params).map(decode);
    },
    update(id, { title, folder }) {
      db.prepare('UPDATE assets SET title = coalesce(?, title), folder = coalesce(?, folder) WHERE id = ?')
        .run(title ?? null, folder ?? null, id);
      return get(id);
    },
    remove: id => db.prepare('DELETE FROM assets WHERE id = ?').run(id).changes,
    addTag: db.transaction((id, name) => {
      db.prepare('INSERT OR IGNORE INTO tags (name) VALUES (?)').run(name);
      db.prepare('INSERT OR IGNORE INTO asset_tags SELECT ?, id FROM tags WHERE name = ?').run(id, name);
      return get(id);
    }),
    removeTag(id, name) {
      db.prepare('DELETE FROM asset_tags WHERE asset_id = ? AND tag_id = (SELECT id FROM tags WHERE name = ?)').run(id, name);
      return get(id);
    },
    getMeta(key) {
      return db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null;
    },
    setMeta(key, value) {
      const text = String(value);
      db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(key, text);
      return text;
    },
    deleteMeta(key) {
      return db.prepare('DELETE FROM meta WHERE key = ?').run(key).changes;
    }
  };
}
