import { Buffer } from 'node:buffer';
import path from 'node:path/posix';

const namespace = 'owner';
const partSize = 80_000;
const assetPrefix = '/data/assets/';

export function stateSession(db) {
  return db.withSession ? db.withSession('first-primary') : db;
}

export async function currentRevision(db) {
  const row = await db.prepare('SELECT revision FROM blackboard_revision WHERE namespace = ?')
    .bind(namespace).first();
  return row?.revision ?? '';
}

export async function loadState(db) {
  const { results } = await db.prepare(`
    SELECT '' AS filename, -1 AS part, COALESCE(
      (SELECT revision FROM blackboard_revision WHERE namespace = ?), ''
    ) AS contents
    UNION ALL
    SELECT filename, part, contents FROM blackboard_files WHERE namespace = ?
    ORDER BY filename, part
  `).bind(namespace, namespace).all();
  const [head, ...rows] = results;
  const files = new Map();
  for (const row of rows) files.set(row.filename, (files.get(row.filename) ?? '') + row.contents);
  for (const [filename, encoded] of files) files.set(filename, Buffer.from(encoded, 'base64'));
  return { revision: head.contents, files };
}

function pendingChanges(before, after) {
  const changes = new Map();
  for (const filename of before.keys()) {
    if (!after.has(filename)) changes.set(filename, null);
  }
  for (const [filename, contents] of after) {
    if (!before.get(filename)?.equals(contents)) changes.set(filename, contents);
  }
  return changes;
}

export async function saveState(db, previous, fs, bucket, context) {
  const changes = pendingChanges(previous.files, fs.files);
  if (!changes.size && !fs.pendingAssets.size) return true;
  const revision = crypto.randomUUID();
  const uploaded = [];
  try {
    for (const [filename, contents] of fs.pendingAssets) {
      const key = revision + filename;
      uploaded.push(key);
      await bucket.put(key, contents);
      changes.set(filename, Buffer.from(key));
    }
  } catch (error) {
    if (uploaded.length) context.waitUntil(bucket.delete(uploaded).catch(console.error));
    throw error;
  }

  const guarded = 'EXISTS (SELECT 1 FROM blackboard_revision WHERE namespace = ? AND revision = ?)';
  const statements = [db.prepare(
    'INSERT OR IGNORE INTO blackboard_revision(namespace, revision) VALUES (?, ?)',
  ).bind(namespace, '')];
  statements.push(db.prepare(`
    DELETE FROM blackboard_files
    WHERE namespace = ? AND filename IN (SELECT value FROM json_each(?)) AND ${guarded}
  `).bind(namespace, JSON.stringify([...changes.keys()]), namespace, previous.revision));
  for (const [filename, contents] of changes) {
    if (!contents) continue;
    const encoded = contents.toString('base64');
    for (let offset = 0, part = 0; offset < Math.max(1, encoded.length); offset += partSize, part++) {
      statements.push(db.prepare(`
        INSERT INTO blackboard_files(namespace, filename, part, contents)
        SELECT ?, ?, ?, ? WHERE ${guarded}
      `).bind(namespace, filename, part, encoded.slice(offset, offset + partSize), namespace, previous.revision));
    }
  }
  statements.push(db.prepare(
    'UPDATE blackboard_revision SET revision = ? WHERE namespace = ? AND revision = ?',
  ).bind(revision, namespace, previous.revision));

  const result = await db.batch(statements);
  const saved = result.at(-1).meta.changes === 1;
  if (!saved && uploaded.length) context.waitUntil(bucket.delete(uploaded).catch(console.error));
  return saved;
}

export function virtualFiles(snapshot, bundled) {
  const files = new Map(snapshot);
  const pendingAssets = new Map();
  const normalize = filename => path.resolve('/', filename);
  const lookup = filename => bundled.get(filename) ?? pendingAssets.get(filename) ?? files.get(filename);

  return {
    files,
    pendingAssets,
    mkdirSync() {},
    readFileSync(filename, encoding) {
      const buffer = lookup(normalize(filename));
      if (!buffer) throw new Error('File not found');
      return encoding ? buffer.toString(encoding) : buffer;
    },
    writeFileSync(filename, contents) {
      const name = normalize(filename);
      if (!name.startsWith('/data/')) throw new Error('Invalid storage path');
      const target = name.startsWith(assetPrefix) ? pendingAssets : files;
      if (target === pendingAssets && files.has(name)) return;
      target.set(name, Buffer.from(contents));
    },
    renameSync(from, to) {
      this.writeFileSync(to, this.readFileSync(from));
      this.rmSync(from);
    },
    rmSync(filename, options = {}) {
      const name = normalize(filename);
      for (const target of [files, pendingAssets]) {
        target.delete(name);
        if (options.recursive) {
          for (const candidate of target.keys()) {
            if (candidate.startsWith(name + '/')) target.delete(candidate);
          }
        }
      }
    },
    statSync(filename) {
      return { size: this.readFileSync(filename).length };
    },
    readdirSync(dirname, options = {}) {
      const prefix = normalize(dirname) + '/';
      const entries = new Map();
      for (const filename of [...files.keys(), ...pendingAssets.keys()]) {
        if (!filename.startsWith(prefix)) continue;
        const [name, nested] = filename.slice(prefix.length).split('/');
        entries.set(name, nested !== undefined);
      }
      return options.withFileTypes
        ? [...entries].map(([name, directory]) => ({ name, isDirectory: () => directory }))
        : [...entries.keys()];
    },
  };
}
