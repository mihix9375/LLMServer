import { lstat, readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { checkedPath } from './workspace.mjs';

const IMAGE_MIME = Object.freeze({
 '.png': 'image/png',
 '.jpg': 'image/jpeg',
 '.jpeg': 'image/jpeg',
 '.webp': 'image/webp',
 '.bmp': 'image/bmp',
 '.gif': 'image/gif',
});
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

function viewError(code, message)
{
 return Object.assign(Error(message), { toolResult: { code, executed: false } });
}

function normalizeWorkspacePath(path)
{
 const raw = String(path ?? '').trim();
 const stripped = raw.startsWith('/workspace/') ? raw.slice('/workspace/'.length) : raw === '/workspace' ? '.' : raw;
 return stripped.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '') || '.';
}

/**
 * Validates and loads an image from the server workspace so 27B Vision can inspect it on the next step.
 */
export async function loadWorkspaceImage({ root, path, signal } = {})
{
 signal?.throwIfAborted?.();
 const cleanPath = normalizeWorkspacePath(path);
 const file = await checkedPath(root, cleanPath);
 const info = await lstat(file);
 if (!info.isFile()) throw viewError('IS_FOLDER', 'WorkspaceFile.ViewImage には画像ファイルのパスを指定してください');

 const ext = extname(cleanPath).toLowerCase();
 const mime = IMAGE_MIME[ext];
 if (!mime)
 {
  throw viewError('VIEW_IMAGE_UNSUPPORTED', `未対応の画像形式です (${ext || '拡張子なし'})。png/jpg/webp/bmp/gif を指定してください`);
 }
 if (info.size > MAX_IMAGE_BYTES)
 {
  throw viewError('VIEW_IMAGE_TOO_LARGE', `画像サイズ (${info.size} B) が上限 (2 MiB) を超えています`);
 }

 const buf = await readFile(file);
 signal?.throwIfAborted?.();
 const fullPath = '/workspace/' + cleanPath.replace(/^\/+/, '');
 return {
  image: { path: fullPath, mime, base64: buf.toString('base64') },
  output: {
   path: cleanPath,
   fullPath,
   mime,
   bytes: buf.length,
   loadedForNextStep: true,
   executed: true,
  },
 };
}
