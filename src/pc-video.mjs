import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const execFileAsync = promisify(execFile);

export async function framesToMp4({ frames = [], fps = 4, signal, ffmpegBin = 'ffmpeg' } = {})
{
  if (!Array.isArray(frames) || frames.length < 2) return null;
  const safeFps = Math.min(8, Math.max(1, Number(fps) || 4));
  const dir = await mkdtemp(join(tmpdir(), 'qwen-pc-vid-'));
  try
  {
    let count = 0;
    for (const frame of frames)
    {
      if (!frame || typeof frame.base64 !== 'string' || !frame.base64) continue;
      const ext = String(frame.mime || '').toLowerCase().includes('png') ? 'png' : 'jpg';
      const buf = Buffer.from(frame.base64, 'base64');
      if (!buf.length) continue;
      await writeFile(join(dir, `frame_${String(count).padStart(3, '0')}.${ext}`), buf);
      count++;
    }
    if (count < 2) return null;
    const firstExt = String(frames[0]?.mime || '').toLowerCase().includes('png') ? 'png' : 'jpg';
    const outPath = join(dir, 'clip.mp4');
    await execFileAsync(ffmpegBin, [
      '-y',
      '-framerate', String(safeFps),
      '-i', join(dir, `frame_%03d.${firstExt}`),
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-crf', '24',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      ...(process.platform === 'linux' ? ['-threads', '4'] : []),
      outPath,
    ], { timeout: 10000, signal });
    const mp4 = await readFile(outPath);
    if (!mp4.length || mp4.length > 3 * 1024 * 1024) return null;
    return {
      mime: 'video/mp4',
      base64: mp4.toString('base64'),
      bytes: mp4.length,
      frames: count,
      fps: safeFps,
      durationSec: Number((count / safeFps).toFixed(2)),
    };
  }
  catch
  {
    return null;
  }
  finally
  {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
