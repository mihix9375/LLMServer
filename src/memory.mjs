import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const MAX_MEMORY_ITEMS = 200;

export class MemoryStore
{
  constructor(dataDir)
  {
    this.dataDir = dataDir;
    this.filePath = dataDir ? join(dataDir, 'memory.json') : null;
    this.items = [];
    this._queue = Promise.resolve();
  }

  _enqueue(fn)
  {
    const next = this._queue.catch(() => {}).then(fn);
    this._queue = next.catch(() => {});
    return next;
  }

  async init()
  {
    if (!this.filePath) return this;
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    try
    {
      const parsed = JSON.parse(await readFile(this.filePath, 'utf8'));
      if (Array.isArray(parsed?.items)) this.items = parsed.items.filter(x => x && typeof x.id === 'string' && typeof x.text === 'string');
    }
    catch (e)
    {
      if (e.code !== 'ENOENT') throw e;
    }
    return this;
  }

  async _save()
  {
    if (!this.filePath) return;
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    const tmp = `${this.filePath}.tmp`;
    await writeFile(tmp, JSON.stringify({ items: this.items }, null, 2), { mode: 0o600 });
    await rename(tmp, this.filePath);
  }

  list()
  {
    return this.items.map(item => ({ ...item, tags: [...(item.tags || [])] }));
  }

  async add({ text, tags = [] } = {})
  {
    const clean = String(text ?? '').trim();
    if (!clean || clean.length > 2000) throw Error('Memory text must contain 1-2000 characters');
    const cleanTags = Array.isArray(tags) ? tags.map(t => String(t ?? '').trim()).filter(Boolean).slice(0, 10) : [];
    return this._enqueue(async () =>
    {
      const item = { id: randomUUID().slice(0, 8), text: clean, tags: cleanTags, createdAt: new Date().toISOString() };
      this.items.push(item);
      if (this.items.length > MAX_MEMORY_ITEMS) this.items.splice(0, this.items.length - MAX_MEMORY_ITEMS);
      await this._save();
      return item;
    });
  }

  async remove(id)
  {
    const key = String(id ?? '').trim();
    if (!key) return false;
    return this._enqueue(async () =>
    {
      const before = this.items.length;
      this.items = this.items.filter(x => x.id !== key);
      if (this.items.length === before) return false;
      await this._save();
      return true;
    });
  }

  contextBlock(maxChars = 2500)
  {
    if (!this.items.length) return '';
    const lines = [];
    let used = 0;
    for (let i = this.items.length - 1; i >= 0; i--)
    {
      const it = this.items[i];
      const tagStr = it.tags?.length ? `[${it.tags.join(',')}] ` : '';
      const line = `- ${tagStr}${it.text}`;
      if (used + line.length + 1 > maxChars) break;
      lines.unshift(line);
      used += line.length + 1;
    }
    return lines.length ? `【永続学習メモリ (/learn)】\n${lines.join('\n')}` : '';
  }
}
