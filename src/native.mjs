import { spawn } from 'node:child_process';
export function native(config, action, root, path, content = '', signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(config.nativeBin, [action, root, path], { stdio: ['pipe', 'pipe', 'pipe'], signal });
    const out = [], err = []; let size = 0, settled = false;
    const fail = e => { if (!settled) { settled = true; reject(e); } };
    child.on('error', fail);
    child.stdout.on('data', data => {
      size += data.length;
      if (size > 1100000) { child.kill(); fail(Error('Native output limit exceeded')); }
      else out.push(data);
    });
    child.stderr.on('data', data => { if (err.length < 8) err.push(data); });
    child.stdin.on('error', e => { if (e.code !== 'EPIPE') fail(e); });
    child.on('close', code => {
      if (settled) return;
      settled = true;
      if (code !== 0) reject(Error(`Native ${action}: ${Buffer.concat(err).toString().trim() || code}`));
      else resolve(Buffer.concat(out).toString());
    });
    child.stdin.end(content);
  });
}
