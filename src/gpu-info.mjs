import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
export const SUPPORTED_BACKENDS = Object.freeze(['vulkan', 'rocm', 'sycl', 'opencl', 'metal', 'cuda', 'cpu']);
const BACKEND_ALIASES = Object.freeze({ hip: 'rocm', oneapi: 'sycl', xpu: 'sycl', vk: 'vulkan' });
const VENDOR_MAP = Object.freeze({ '0x1002': 'amd', '0x8086': 'intel', '0x10de': 'nvidia', '0x106b': 'apple' });
const defaultExec = (cmd, args, opts = {}) => execFileAsync(cmd, args, { timeout: 1500, encoding: 'utf8', ...opts });

export function normalizeBackend(raw)
{
  const key = String(raw || '').trim().toLowerCase();
  if (!key || key === 'auto') return 'auto';
  const mapped = BACKEND_ALIASES[key] || key;
  return SUPPORTED_BACKENDS.includes(mapped) ? mapped : 'auto';
}

export function resolveGpuCapabilities(config = {}, env = process.env)
{
  const rawLayers = config?.gpu?.layers ?? env.QWEN_GPU_LAYERS;
  const parsedLayers = rawLayers !== undefined && rawLayers !== '' ? Number(rawLayers) : null;
  return {
    configuredBackend: normalizeBackend(config?.gpu?.backend || env.QWEN_GPU_BACKEND || 'auto'),
    supportedBackends: [...SUPPORTED_BACKENDS],
    cudaRequired: false,
    device: config?.gpu?.device || env.QWEN_LLAMA_DEVICE || null,
    layers: Number.isInteger(parsedLayers) ? parsedLayers : null,
  };
}

export function parseNvidiaSmi(stdout)
{
  const line = String(stdout || '').trim().split(/\r?\n/)[0] || '';
  if (!line) return null;
  const parts = line.split(',').map(s => s.trim());
  const nums = parts.slice(0, 4).map(Number);
  if (parts.length < 3 || !nums.slice(0, 3).every(Number.isFinite) || nums[0] <= 0) return null;
  const [totalMiB, usedMiB, freeMiB, util = 0] = nums;
  return {
    available: true, totalMiB, usedMiB, freeMiB,
    usageRatio: Number((usedMiB / totalMiB).toFixed(4)),
    utilizationPercent: Number.isFinite(util) ? util : 0,
    source: 'nvidia-smi', vendor: 'nvidia', deviceName: parts[4] || null,
  };
}

export function parseRocmSmi(stdout)
{
  let parsed;
  try { parsed = JSON.parse(String(stdout || '')); } catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;
  const card = Object.values(parsed).find(v => v && typeof v === 'object') || parsed;
  const totalBytes = Number(card['VRAM Total Memory (B)'] ?? card['vram_total'] ?? 0);
  const usedBytes = Number(card['VRAM Total Used Memory (B)'] ?? card['vram_used'] ?? 0);
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
  const totalMiB = Math.round(totalBytes / 1048576);
  const usedMiB = Number.isFinite(usedBytes) ? Math.round(usedBytes / 1048576) : 0;
  const util = Number(card['GPU use (%)'] ?? card['gpu_use'] ?? 0);
  return {
    available: true, totalMiB, usedMiB, freeMiB: Math.max(0, totalMiB - usedMiB),
    usageRatio: Number((usedMiB / Math.max(1, totalMiB)).toFixed(4)),
    utilizationPercent: Number.isFinite(util) ? util : 0,
    source: 'rocm-smi', vendor: 'amd',
    deviceName: String(card['Card series'] || card['Card Series'] || card['Card model'] || '').trim() || null,
  };
}

export function parseVulkanSummary(stdout)
{
  const devices = [];
  let cur = null;
  const flush = () => { if (cur && cur.name && cur.type !== 'PHYSICAL_DEVICE_TYPE_CPU') devices.push(cur); cur = null; };
  for (const raw of String(stdout || '').split(/\r?\n/))
  {
    const line = raw.trim();
    if (/^GPU\d+:/.test(line)) { flush(); cur = { vendor: null, name: null, type: 'UNKNOWN', backend: 'vulkan' }; continue; }
    if (!cur) continue;
    let m = line.match(/^vendorID\s*=\s*(0x[0-9a-fA-F]+)/);
    if (m) cur.vendor = VENDOR_MAP[m[1].toLowerCase()] || m[1].toLowerCase();
    else if ((m = line.match(/^deviceType\s*=\s*(\S+)/))) cur.type = m[1];
    else if ((m = line.match(/^deviceName\s*=\s*(.+)$/))) cur.name = m[1].trim();
  }
  flush();
  return devices;
}

export function parseSystemProfiler(stdout)
{
  let parsed;
  try { parsed = JSON.parse(String(stdout || '')); } catch { return null; }
  const first = Array.isArray(parsed?.SPDisplaysDataType) ? parsed.SPDisplaysDataType[0] : null;
  if (!first) return null;
  const rawVendor = String(first.spdisplays_vendor || '').toLowerCase();
  const vendor = rawVendor.includes('apple') ? 'apple' : rawVendor.includes('amd') ? 'amd' : rawVendor.includes('intel') ? 'intel' : null;
  return { vendor, deviceName: String(first.sppci_model || first._name || '').trim() || null, backend: 'metal', cudaFreeReady: true };
}

async function readTrim(path)
{
  try { return (await readFile(path, 'utf8')).trim(); } catch { return ''; }
}

export async function readLinuxDrmTelemetry(sysfsRoot = '/sys/class/drm')
{
  let entries = [];
  try { entries = await readdir(sysfsRoot); } catch { return null; }
  for (const card of entries.filter(name => /^card\d+$/.test(name)).sort())
  {
    const devDir = join(sysfsRoot, card, 'device');
    const totalBytes = Number(await readTrim(join(devDir, 'mem_info_vram_total')));
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) continue;
    const usedBytes = Number(await readTrim(join(devDir, 'mem_info_vram_used'))) || 0;
    const util = Number(await readTrim(join(devDir, 'gpu_busy_percent')));
    const vendorHex = (await readTrim(join(devDir, 'vendor'))).toLowerCase();
    const totalMiB = Math.round(totalBytes / 1048576);
    const usedMiB = Math.round(usedBytes / 1048576);
    return {
      available: true, totalMiB, usedMiB, freeMiB: Math.max(0, totalMiB - usedMiB),
      usageRatio: Number((usedMiB / Math.max(1, totalMiB)).toFixed(4)),
      utilizationPercent: Number.isFinite(util) && util >= 0 ? util : 0,
      source: 'drm-sysfs', vendor: VENDOR_MAP[vendorHex] || vendorHex || null,
      deviceName: (await readTrim(join(devDir, 'product_name'))) || null,
    };
  }
  return null;
}

export async function queryGpuTelemetry({ config = {}, env = process.env, platform = process.platform, exec = defaultExec, sysfsRoot = '/sys/class/drm' } = {})
{
  const configuredBackend = normalizeBackend(config?.gpu?.backend || env.QWEN_GPU_BACKEND || 'auto');
  const base = { available: false, totalMiB: 0, usedMiB: 0, freeMiB: 0, usageRatio: 0, utilizationPercent: 0, source: 'none', backend: configuredBackend, vendor: null, deviceName: null, gpuDetected: false, cudaFreeReady: false, devices: [] };
  if (configuredBackend === 'cpu') return { ...base, source: 'cpu' };

  let vram = platform === 'linux' ? await readLinuxDrmTelemetry(sysfsRoot) : null;
  if (!vram && platform === 'linux') try { vram = parseRocmSmi((await exec('rocm-smi', ['--showmeminfo', 'vram', '--showuse', '--showproductname', '--json'])).stdout); } catch {}
  if (!vram) try { vram = parseNvidiaSmi((await exec('nvidia-smi', ['--query-gpu=memory.total,memory.used,memory.free,utilization.gpu,name', '--format=csv,noheader,nounits'])).stdout); } catch {}

  const out = vram ? { ...base, ...vram } : { ...base };
  if (platform === 'linux' || platform === 'win32')
  {
    try { out.devices = parseVulkanSummary((await exec('vulkaninfo', ['--summary'])).stdout); } catch {}
  }
  else if (platform === 'darwin')
  {
    try
    {
      const mac = parseSystemProfiler((await exec('system_profiler', ['SPDisplaysDataType', '-json'])).stdout);
      if (mac) { out.vendor = out.vendor || mac.vendor; out.deviceName = out.deviceName || mac.deviceName; out.cudaFreeReady = true; out.gpuDetected = true; if (out.source === 'none') out.source = 'system_profiler'; }
    }
    catch {}
  }
  if (out.devices.length)
  {
    out.cudaFreeReady = true; out.gpuDetected = true;
    out.vendor = out.vendor || out.devices[0].vendor;
    out.deviceName = out.deviceName || out.devices[0].name;
    if (out.source === 'none') out.source = 'vulkaninfo';
  }

  let resolved = configuredBackend;
  if (resolved === 'auto')
  {
    if (out.devices.length) resolved = 'vulkan';
    else if (out.source === 'rocm-smi' || (out.source === 'drm-sysfs' && out.vendor === 'amd')) resolved = 'rocm';
    else if (out.source === 'nvidia-smi') resolved = 'cuda';
    else if (platform === 'darwin' && out.gpuDetected) resolved = 'metal';
    else resolved = 'cpu';
  }
  out.backend = resolved;
  out.cudaFreeReady = out.cudaFreeReady || ['vulkan', 'rocm', 'sycl', 'opencl', 'metal'].includes(resolved);
  out.gpuDetected = Boolean(out.available || out.devices.length > 0 || out.deviceName);
  return out;
}
