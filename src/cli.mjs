import { access, readFile, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { loadConfig } from './config.mjs';
import { ModelClient } from './model.mjs';
import { Jobs } from './jobs.mjs';
import { createApi } from './server.mjs';
import { Settings } from './settings.mjs';
import { queryGpuTelemetry, resolveGpuCapabilities } from './gpu-info.mjs';

const [command = 'help', ...args] = process.argv.slice(2);
const config = await loadConfig();
const model = new ModelClient(config);
const api = `http://${config.host === '::1' ? '[::1]' : config.host}:${config.port}`;
async function request(path, body) {
  const res = await fetch(api + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10000) });
  const value = await res.json(); if (!res.ok) throw Error(value.error || `HTTP ${res.status}`); return value;
}
try {
  if (command === 'doctor') {
    await access(config.nativeBin, constants.X_OK);
    console.log(JSON.stringify({ node: process.version, nativeBin: config.nativeBin, modelUrl: config.modelUrl, gpu: await queryGpuTelemetry({ config }), models: await model.doctor() }, null, 2));
  } else if (command === 'gpu') {
    console.log(JSON.stringify({ capabilities: resolveGpuCapabilities(config), telemetry: await queryGpuTelemetry({ config }), hint: 'bash scripts/build-llama-gpu.sh --check' }, null, 2));
  } else if (command === 'serve') {
    await access(config.nativeBin, constants.X_OK);
    try {
      await model.doctor();
      const props = await model.props();
      config.contextWindow = props.default_generation_settings.n_ctx;
    } catch (e) {
      console.warn('Model service not reachable during startup (can be started on-demand):', e.message);
    }
    const jobs = await new Jobs(config, model).init();
    const settings=new Settings(jobs),server = createApi(jobs,settings),servers=[server];
    if(config.https?.enabled){const tls={key:await readFile(config.https.key),cert:await readFile(config.https.cert)};const secure=createApi(jobs,settings,{tls});servers.push(secure);secure.listen(config.https.port,config.https.host,()=>console.log(`Qwen27 HTTPS: https://${config.https.host}:${config.https.port}`));}
    let closing = false;
    const stop = async () => {
      if (closing) return; closing = true;
      for(const item of servers)item.close();
      await jobs.close();
      for(const item of servers)item.closeAllConnections();
    };
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
    for(const item of servers)item.on('error', async e => { console.error(e.message);for(const listener of servers){listener.close();listener.closeAllConnections();}await jobs.close(); process.exitCode = 1; });
    server.listen(config.port, config.host, () => console.log(`Qwen27 framework: ${api}`));
  } else if (command === 'run') {
    // All requests go through the service, keeping one shared model queue.
    let goalParts = [], filePath = null;
    const options = {};
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--plan') {
        options.planMode = true;
      } else if (arg === '--direct') {
        options.planMode = false;
      } else if (arg === '--role' && i + 1 < args.length) {
        options.modelRole = args[++i];
      } else if (arg === '--parent' && i + 1 < args.length) {
        options.parentJobId = args[++i];
      } else if (arg === '--context' && i + 1 < args.length) {
        options.contextWindow = parseInt(args[++i], 10);
      } else if (arg === '--tokens' && i + 1 < args.length) {
        options.maxTokens = parseInt(args[++i], 10);
      } else if (arg === '--file' && i + 1 < args.length) {
        filePath = args[++i];
      } else {
        goalParts.push(arg);
      }
    }
    const goal = filePath ? await readFile(filePath, 'utf8') : goalParts.join(' ');
    const body = { goal };
    if (Object.keys(options).length > 0) body.options = options;
    const submitted = await request('/jobs', body);
    console.log(`job: ${submitted.id}`);
    let last;
    while (true) {
      const job = await request('/jobs/' + submitted.id);
      if (job.stage !== last) { console.log(job.stage); last = job.stage; }
      if (!['queued', 'running'].includes(job.status)) {
        console.log(job.result?.review.final_answer || job.error || job.status);
        if (job.result) console.log(JSON.stringify({ status: job.status, achieved: job.result.achieved, iterations: job.result.iterations, stopReason: job.result.stopReason, modelApproved: job.result.review.approved, testsExecuted: false, artifactDir: job.result.artifactDir }, null, 2));
        process.exitCode = job.status !== 'completed' ? 1 : (job.result.achieved ?? job.result.review.approved) ? 0 : 2;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  } else if (command === 'status') console.log(JSON.stringify(await request(args[0] ? '/jobs/' + args[0] : '/jobs'), null, 2));
  else if (command === 'cancel') {
    if (!args[0]) throw Error('Provide job id');
    console.log(JSON.stringify(await request('/jobs/' + args[0] + '/cancel', {}), null, 2));
  } else if (command === 'lock-info') {
    const path = config.dataDir + '/instance.lock';
    console.log(JSON.stringify({ path, pid: await readFile(path, 'utf8'), modified: (await stat(path)).mtime }, null, 2));
  } else console.log('node src/cli.mjs doctor|gpu|serve|run [options] "依頼"|status [id]|cancel id|lock-info\n  run options: --plan, --direct, --role <planner|worker>, --parent <id>, --context <n>, --tokens <n>, --file <path>');
} catch (e) { console.error(e.message); process.exitCode = 1; }
