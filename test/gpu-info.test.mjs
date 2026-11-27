import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.mjs';
import { ModelClient } from '../src/model.mjs';
import { createApi } from '../src/server.mjs';
import {
  normalizeBackend, parseNvidiaSmi, parseRocmSmi, parseSystemProfiler,
  parseVulkanSummary, queryGpuTelemetry, readLinuxDrmTelemetry, resolveGpuCapabilities
} from '../src/gpu-info.mjs';

test('normalizeBackend and resolveGpuCapabilities accept non-CUDA backends', () =>
{
  assert.equal(normalizeBackend('HIP'), 'rocm');
  assert.equal(normalizeBackend('xpu'), 'sycl');
  assert.equal(normalizeBackend('vk'), 'vulkan');
  assert.equal(normalizeBackend('unknown-x'), 'auto');
  const cap = resolveGpuCapabilities({ gpu: { backend: 'vulkan', device: 'Vulkan0', layers: 99 } }, {});
  assert.equal(cap.configuredBackend, 'vulkan');
  assert.equal(cap.cudaRequired, false);
  assert.equal(cap.device, 'Vulkan0');
  assert.equal(cap.layers, 99);
  assert.ok(cap.supportedBackends.includes('vulkan'));
  assert.ok(cap.supportedBackends.includes('rocm'));
});

test('readLinuxDrmTelemetry reads AMD sysfs VRAM and GPU busy percent cleanly', async () =>
{
  const dir = await mkdtemp(join(tmpdir(), 'qwen-drm-'));
  try
  {
    const dev = join(dir, 'card0', 'device');
    await mkdir(dev, { recursive: true });
    await mkdir(join(dir, 'card0-DP-1'), { recursive: true });
    await writeFile(join(dev, 'vendor'), '0x1002\n');
    await writeFile(join(dev, 'product_name'), 'Radeon RX 7900 XTX\n');
    await writeFile(join(dev, 'mem_info_vram_total'), String(24576 * 1048576));
    await writeFile(join(dev, 'mem_info_vram_used'), String(4096 * 1048576));
    await writeFile(join(dev, 'gpu_busy_percent'), '37\n');

    const res = await readLinuxDrmTelemetry(dir);
    assert.equal(res.available, true);
    assert.equal(res.source, 'drm-sysfs');
    assert.equal(res.vendor, 'amd');
    assert.equal(res.deviceName, 'Radeon RX 7900 XTX');
    assert.equal(res.totalMiB, 24576);
    assert.equal(res.usedMiB, 4096);
    assert.equal(res.freeMiB, 20480);
    assert.equal(res.utilizationPercent, 37);
  }
  finally { await rm(dir, { recursive: true, force: true }); }
});

test('parseRocmSmi, parseNvidiaSmi, parseVulkanSummary, and parseSystemProfiler parse vendor outputs', () =>
{
  const rocm = parseRocmSmi(JSON.stringify({
    card0: { 'Card series': 'AMD Radeon RX 7800 XT', 'VRAM Total Memory (B)': 17179869184, 'VRAM Total Used Memory (B)': 2147483648, 'GPU use (%)': '18' }
  }));
  assert.equal(rocm.available, true);
  assert.equal(rocm.vendor, 'amd');
  assert.equal(rocm.source, 'rocm-smi');
  assert.equal(rocm.totalMiB, 16384);
  assert.equal(rocm.usedMiB, 2048);

  const nv = parseNvidiaSmi('32768, 1024, 31744, 12, Tesla V100\n');
  assert.equal(nv.available, true);
  assert.equal(nv.vendor, 'nvidia');
  assert.equal(nv.deviceName, 'Tesla V100');

  const vk = parseVulkanSummary([
    'Devices:',
    '========',
    'GPU0:',
    '\tvendorID = 0x1002',
    '\tdeviceType = PHYSICAL_DEVICE_TYPE_DISCRETE_GPU',
    '\tdeviceName = AMD Radeon Graphics (RADV NAVI31)',
    'GPU1:',
    '\tvendorID = 0x10005',
    '\tdeviceType = PHYSICAL_DEVICE_TYPE_CPU',
    '\tdeviceName = llvmpipe (LLVM 19.1)',
  ].join('\n'));
  assert.equal(vk.length, 1);
  assert.equal(vk[0].vendor, 'amd');
  assert.equal(vk[0].backend, 'vulkan');

  const mac = parseSystemProfiler(JSON.stringify({ SPDisplaysDataType: [{ sppci_model: 'Apple M3 Max', spdisplays_vendor: 'sppci_vendor_Apple' }] }));
  assert.equal(mac.backend, 'metal');
  assert.equal(mac.vendor, 'apple');
  assert.equal(mac.cudaFreeReady, true);
});

test('queryGpuTelemetry resolves fallback order without CUDA and honors cpu override', async () =>
{
  const vkExec = async cmd =>
  {
    if (cmd === 'vulkaninfo') return { stdout: 'GPU0:\n\tvendorID = 0x8086\n\tdeviceType = PHYSICAL_DEVICE_TYPE_INTEGRATED_GPU\n\tdeviceName = Intel Arc Graphics\n' };
    throw Object.assign(Error('missing'), { code: 'ENOENT' });
  };
  const intel = await queryGpuTelemetry({ platform: 'linux', sysfsRoot: '/nonexistent-drm', exec: vkExec, env: {} });
  assert.equal(intel.backend, 'vulkan');
  assert.equal(intel.source, 'vulkaninfo');
  assert.equal(intel.vendor, 'intel');
  assert.equal(intel.cudaFreeReady, true);
  assert.equal(intel.gpuDetected, true);

  const cpu = await queryGpuTelemetry({ platform: 'linux', exec: vkExec, env: { QWEN_GPU_BACKEND: 'cpu' } });
  assert.equal(cpu.backend, 'cpu');
  assert.equal(cpu.cudaFreeReady, false);

  const macExec = async cmd =>
  {
    if (cmd === 'system_profiler') return { stdout: JSON.stringify({ SPDisplaysDataType: [{ sppci_model: 'Apple M2 Pro', spdisplays_vendor: 'Apple' }] }) };
    throw Error('nope');
  };
  const mac = await queryGpuTelemetry({ platform: 'darwin', exec: macExec, env: {} });
  assert.equal(mac.backend, 'metal');
  assert.equal(mac.cudaFreeReady, true);
});

test('config validation, /health capabilities, and ModelClient.perf work cleanly for non-CUDA GPU config', async () =>
{
  const dir = await mkdtemp(join(tmpdir(), 'qwen-cfg-gpu-'));
  try
  {
    const cfgPath = join(dir, 'config.json');
    await writeFile(cfgPath, JSON.stringify({ gpu: { backend: 'vulkan', device: 'Vulkan0', layers: 99, flashAttn: 'auto' } }));
    const cfg = await loadConfig(cfgPath, { useRuntime: false });
    assert.equal(cfg.gpu.backend, 'vulkan');

    await writeFile(cfgPath, JSON.stringify({ gpu: { backend: 'bogus' } }));
    await assert.rejects(() => loadConfig(cfgPath, { useRuntime: false }), /Invalid gpu\.backend/);

    const client = new ModelClient(cfg);
    const perf = await client.perf(cfg);
    assert.ok(perf.gpu && perf.vram);
    assert.equal(typeof perf.gpu.cudaFreeReady, 'boolean');

    const api = createApi({ config: { model: 'Qwen27', gpu: { backend: 'vulkan' } }, jobs: new Map(), pending: [], conversations: () => [] });
    await new Promise(r => api.listen(0, '127.0.0.1', r));
    try
    {
      const { port } = api.address();
      const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
      assert.equal(health.capabilities.gpu.configuredBackend, 'vulkan');
      assert.equal(health.capabilities.gpu.cudaRequired, false);
    }
    finally
    {
      api.closeAllConnections();
      await new Promise(r => api.close(r));
    }
  }
  finally { await rm(dir, { recursive: true, force: true }); }
});
