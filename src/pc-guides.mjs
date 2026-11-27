import { readFile, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const GUIDE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'references', 'pc_guides');
const MAX_GUIDE_CHARS = 4500;

async function readIfText(filePath)
{
  try
  {
    const text = await readFile(filePath, 'utf8');
    return text.trim();
  }
  catch
  {
    return '';
  }
}

export async function loadPcGuide({ windowTitle = '', goal = '', workDir = '' } = {})
{
  const haystack = `${windowTitle}\n${goal}`;
  const sections = [];

  try
  {
    const rawIndex = await readFile(join(GUIDE_ROOT, 'index.json'), 'utf8');
    const entries = JSON.parse(rawIndex);
    if (Array.isArray(entries))
    {
      for (const entry of entries)
      {
        if (!entry?.file || !entry?.match) continue;
        const re = new RegExp(entry.match, 'i');
        if (!re.test(haystack)) continue;
        const body = await readIfText(join(GUIDE_ROOT, entry.file));
        if (body) sections.push({ id: entry.id || entry.file, title: entry.title || entry.file, text: body });
      }
    }
  }
  catch
  {
    // Built-in guide index is optional.
  }

  if (workDir)
  {
    const customDir = join(workDir, '.pc-guide');
    try
    {
      const files = (await readdir(customDir)).filter(name => /\.(md|txt)$/i.test(name)).sort();
      for (const file of files.slice(0, 4))
      {
        const body = await readIfText(join(customDir, file));
        if (body) sections.push({ id: `workspace:${file}`, title: file, text: body });
      }
    }
    catch
    {
      // Workspace-specific guide directory is optional.
    }
  }

  if (!sections.length) return null;
  let combined = sections.map(s => s.text).join('\n\n---\n\n');
  if (combined.length > MAX_GUIDE_CHARS) combined = combined.slice(0, MAX_GUIDE_CHARS) + '\n…(省略)';
  return {
    windowTitle: windowTitle || null,
    sources: sections.map(s => s.id),
    text: combined,
  };
}
