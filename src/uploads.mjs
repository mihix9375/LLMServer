import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { validateAttachments } from './attachments.mjs';

const ID_PATTERN = /^[A-Za-z0-9_-]{8,80}$/;
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

function normalizeIp(ip)
{
 const raw = String(ip ?? '').trim();
 return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

function httpError(status, message)
{
 return Object.assign(Error(message), { status });
}

/**
 * Manages pre-uploaded draft attachments staged before or during a job run.
 */
export class StagedUploads
{
 constructor(dir, { ttlMs = DEFAULT_TTL_MS, maxFiles = 64, maxTotalBytes = 32 * 1024 * 1024 } = {})
 {
  this.dir = dir;
  this.ttlMs = ttlMs;
  this.maxFiles = maxFiles;
  this.maxTotalBytes = maxTotalBytes;
 }

 async init()
 {
  await mkdir(this.dir, { recursive: true, mode: 0o700 });
  await this.cleanupExpired();
 }

 filePath(id)
 {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw httpError(400, 'Invalid upload ID');
  return join(this.dir, `${id}.json`);
 }

 async cleanupExpired()
 {
  const cutoff = Date.now() - this.ttlMs;
  let entries = [];
  try { entries = await readdir(this.dir, { withFileTypes: true }); }
  catch (e) { if (e.code === 'ENOENT') return; throw e; }
  for (const entry of entries)
  {
   if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
   const full = join(this.dir, entry.name);
   try
   {
    const info = await stat(full);
    if (info.mtimeMs < cutoff) await rm(full, { force: true });
   }
   catch {}
  }
 }

 async stage(files, ownerIp)
 {
  const checked = validateAttachments(files);
  if (!checked.length) throw httpError(400, 'No files provided');
  await this.cleanupExpired();
  await mkdir(this.dir, { recursive: true, mode: 0o700 });
  let currentCount = 0;
  let currentBytes = 0;
  for (const entry of await readdir(this.dir, { withFileTypes: true }))
  {
   if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
   currentCount++;
   const full = join(this.dir, entry.name);
   try
   {
    const row = JSON.parse(await readFile(full, 'utf8'));
    currentBytes += Number.isFinite(row?.bytes) ? row.bytes : (await stat(full)).size;
   }
   catch
   {
    try { currentBytes += (await stat(full)).size; } catch {}
   }
  }
  const incomingBytes = checked.reduce((sum, f) => sum + f.bytes.length, 0);
  if (currentCount + checked.length > this.maxFiles || currentBytes + incomingBytes > this.maxTotalBytes)
  {
   throw httpError(429, '一時アップロードの上限に達しました。古い添付を削除するか時間を置いて再試行してください');
  }
  const ip = normalizeIp(ownerIp);
  const uploaded = [];
  for (const file of checked)
  {
   const id = randomUUID();
   const record = { id, path: file.path, base64: file.base64, bytes: file.bytes.length, ownerIp: ip, createdAt: new Date().toISOString() };
   await writeFile(this.filePath(id), JSON.stringify(record), { mode: 0o600, flag: 'wx' });
   uploaded.push({ id, path: file.path, bytes: file.bytes.length });
  }
  return { uploaded };
 }

 async readRecord(id, requesterIp)
 {
  let raw;
  try { raw = await readFile(this.filePath(id), 'utf8'); }
  catch (e)
  {
   if (e.code === 'ENOENT') throw httpError(404, `Upload not found or expired: ${id}`);
   throw e;
  }
  const row = JSON.parse(raw);
  const expected = normalizeIp(row.ownerIp);
  const actual = normalizeIp(requesterIp);
  if (expected && actual && expected !== actual) throw httpError(403, 'Upload belongs to another client');
  return row;
 }

 async resolve(uploadIds = [], inlineFiles = [], requesterIp)
 {
  if (uploadIds !== undefined && !Array.isArray(uploadIds)) throw httpError(400, 'uploadIds must be an array');
  if (inlineFiles !== undefined && !Array.isArray(inlineFiles)) throw httpError(400, 'files must be an array');
  const ids = uploadIds || [];
  if (ids.length > 5) throw httpError(400, 'Attach up to five files');
  const inline = inlineFiles || [];
  if (ids.length + inline.length > 5) throw httpError(400, 'Attach up to five files');
  const seen = new Set();
  const stagedFiles = [];
  for (const id of ids)
  {
   if (seen.has(id)) throw httpError(400, `Duplicate upload ID: ${id}`);
   seen.add(id);
   const row = await this.readRecord(id, requesterIp);
   stagedFiles.push({ path: row.path, base64: row.base64 });
  }
  const combined = [...stagedFiles, ...inline];
  validateAttachments(combined);
  return { files: combined, stagedIds: [...seen] };
 }

 async consume(uploadIds = [])
 {
  for (const id of uploadIds)
  {
   try { await rm(this.filePath(id), { force: true }); }
   catch {}
  }
 }

 async remove(id, requesterIp)
 {
  await this.readRecord(id, requesterIp);
  await rm(this.filePath(id), { force: true });
  return { ok: true, id };
 }
}
