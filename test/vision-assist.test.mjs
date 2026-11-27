import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveVisionUrl, formatVisionSummary, buildChatVisionBlock, analyzeImageVision } from '../src/vision.mjs';
import { runFastChat } from '../src/chat-fast.mjs';
import { detectChatSearchPlan } from '../src/chat-search-intent.mjs';
import { Workspace } from '../src/workspace.mjs';

test('resolveVisionUrl allows loopback endpoints and rejects disabled or non-loopback URLs', () =>
{
 assert.equal(resolveVisionUrl({}), 'http://127.0.0.1:8085');
 assert.equal(resolveVisionUrl({ vision: { url: 'http://localhost:9085/' } }), 'http://localhost:9085');
 assert.equal(resolveVisionUrl({ vision: { enabled: false } }), '');
 for (const val of ['off', 'none', 'disabled', 'false', '0', 'http://192.168.1.10:8085', 'ftp://127.0.0.1:8085', 'not-a-url'])
  assert.equal(resolveVisionUrl({ vision: { url: val } }), '', val);
});

test('formatVisionSummary and buildChatVisionBlock render graphic shapes, arrows, and landscape details', () =>
{
 const graphicSummary = formatVisionSummary({
  ok: true, width: 640, height: 360, sceneKind: 'graphic',
  dominantColors: [{ color: 'white/白', ratio: 0.72 }, { color: 'blue/青', ratio: 0.16 }],
  caption: 'A flowchart showing a red circle pointing right to a blue square and green triangle.',
  denseRegions: [{ label: 'blue square', center: [0.5, 0.5] }],
  yoloeObjects: [{ label: 'arrow', confidence: 0.88, center: [0.35, 0.5], areaRatio: 0.04 }],
  geometry: {
   shapes: [{ kind: 'circle', color: 'red/赤', center: [0.2, 0.5] }, { kind: 'rectangle', color: 'blue/青', center: [0.5, 0.5] }, { kind: 'triangle', color: 'green/緑', center: [0.8, 0.5] }],
   arrows: [{ direction: 'right', from: [0.28, 0.5], to: [0.42, 0.5] }],
  },
 });
 assert.match(graphicSummary, /図表・記号・UI \(640x360\)/);
 assert.match(graphicSummary, /red\/赤円\(0\.20,0\.50\)/);
 assert.match(graphicSummary, /右向き\(→\)\[0\.28,0\.50->0\.42,0\.50\]/);

 const photoBlock = buildChatVisionBlock([{
  path: '/workspace/uploads/mountain.jpg',
  result: { ok: true, width: 1024, height: 680, sceneKind: 'photo', caption: 'Snow-capped Mount Fuji rising above calm lake water under a clear blue sky.', yoloeObjects: [{ label: 'mountain', confidence: 0.92, center: [0.5, 0.4], areaRatio: 0.45 }], geometry: { shapes: [], arrows: [] } },
 }]);
 assert.match(photoBlock, /\[画像補助解析 \(Florence-2\+YOLOE\+幾何解析\)\]/);
 assert.match(photoBlock, /写真・風景 \(1024x680\)/);
 assert.match(photoBlock, /Snow-capped Mount Fuji/);
});

test('analyzeImageVision handles mock server, failures, and aborts cleanly', async () =>
{
 const srv = createServer(async (req, res) =>
 {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  assert.equal(JSON.parse(Buffer.concat(chunks).toString('utf8')).imageBase64, 'ZmFrZQ==');
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, sceneKind: 'photo', caption: 'A coastal sunset landscape.' }));
 });
 await new Promise(r => srv.listen(0, '127.0.0.1', r));
 try
 {
  const { port } = srv.address();
  const ok = await analyzeImageVision({ base64: 'ZmFrZQ==', config: { vision: { url: `http://127.0.0.1:${port}` } } });
  assert.equal(ok?.sceneKind, 'photo');
  assert.equal(ok?.caption, 'A coastal sunset landscape.');
  assert.equal(await analyzeImageVision({ base64: 'ZmFrZQ==', config: { vision: { enabled: false } } }), null);
  assert.equal(await analyzeImageVision({ base64: 'ZmFrZQ==', config: { vision: { url: 'http://127.0.0.1:1', timeoutMs: 400 } } }), null);
 }
 finally { srv.close(); }
});

test('runFastChat uses fast vision mode, concise default cap for normal images, bounded thinking on complex/multi-view images, and keeps text-only reasoning none', async () =>
{
 const root = await mkdtemp(join(tmpdir(), 'qwen-vis-fast-'));
 const id = '00000000-0000-4000-8000-000000000101';
 const workspace = new Workspace({ workspaceRoot: root });
 const wsRoot = await workspace.open(id);
 await mkdir(join(wsRoot, 'uploads'), { recursive: true });
 await writeFile(join(wsRoot, 'uploads', 'diagram.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
 const captured = [], capturedOpts = [], stages = [], answers = [], visionReqs = [];
 let calls = 0, ocrCalls = 0;
 await runFastChat({
  goal: 'この図解の意味を詳しく教えて', rawGoal: 'この図解の意味を詳しく教えて', dir: await mkdtemp(join(tmpdir(), 'qwen-vis-dir-')), workspace,
  onStage: async s => { stages.push(s); }, onAnswer: async a => { answers.push(a); },
  config: {
   workMode: 'chat', contextWindow: 16384, maxTokens: 640, reasoningEffort: 'none', reasoningBudgetTokens: 0, workspaceRoot: root, workspaceId: id, attachments: [{ path: 'uploads/diagram.png', bytes: 8 }], webSearch: false,
   vision: { analyzer: async req => { calls++; visionReqs.push(req); return { ok: true, width: 640, height: 360, sceneKind: 'graphic', caption: 'A diagram with a red circle connected to a blue square.', geometry: { shapes: [{ kind: 'circle', color: 'red/赤', center: [0.25, 0.5] }], arrows: [{ direction: 'right', from: [0.3, 0.5], to: [0.5, 0.5] }] } }; } },
   ocr: { runner: async () => { ocrCalls++; return { ok: true, engine: 'glm-ocr', text: '大三元', views: [{ view: '通常', text: '三元' }, { view: '傾き補正+18°', text: '大三元' }], rotatedDegrees: 180, uprightBase64: 'VVBS', uprightMime: 'image/jpeg' }; } },
  },
  model: { async chatText(messages, opts) { captured.push(messages); capturedOpts.push(opts); await opts.onPartial?.({ modelReasoning: '内部思考' }); await opts.onPartial?.({ modelReasoning: '内部思考', answer: '赤い円から青い四角へ矢印がつながっています。' }); return { text: '赤い円から青い四角へ矢印がつながっています。', truncated: false }; } },
 });
 assert.equal(calls, 1); assert.equal(ocrCalls, 1);
 assert.equal(visionReqs[0].mode, 'fast'); assert.equal(visionReqs[0].maxDim, 768);
 assert.ok(stages.includes('tool:vision.analyze'));
 assert.match(captured[0].at(-1).content, /\[画像補助解析 \(Florence-2\+YOLOE\+幾何解析\)\]/);
 assert.match(captured[0].at(-1).content, /red\/赤円\(0\.25,0\.50\)/);
 assert.match(captured[0].at(-1).content, /\[画像文字起こし補助 \(GLM-OCR \/ マルチビュー\)\][\s\S]*大三元/);
 assert.equal(capturedOpts[0].images[0].base64, 'VVBS'); assert.equal(capturedOpts[0].images[0].mime, 'image/jpeg');
 assert.equal(capturedOpts[0].reasoningEffort, 'low'); assert.equal(capturedOpts[0].reasoningBudgetTokens, 96); assert.equal(capturedOpts[0].maxTokens, 768);
 assert.deepEqual(answers, ['赤い円から青い四角へ矢印がつながっています。']);

 await runFastChat({
  goal: '添付したファイルを確認してください。', rawGoal: '添付したファイルを確認してください。', dir: await mkdtemp(join(tmpdir(), 'qwen-vis-concise-')), workspace,
  config: {
   workMode: 'chat', contextWindow: 16384, maxTokens: 640, reasoningEffort: 'none', reasoningBudgetTokens: 0, workspaceRoot: root, workspaceId: id, attachments: [{ path: 'uploads/diagram.png', bytes: 8 }], webSearch: false,
   vision: { analyzer: async () => ({ ok: true, width: 640, height: 360, sceneKind: 'graphic', caption: 'Terminal screenshot.', geometry: { shapes: [], arrows: [] } }) },
   ocr: { runner: async () => ({ ok: true, engine: 'glm-ocr', text: 'screenfetch\nOS: Linux' }) },
  },
  model: { async chatText(messages, opts) { captured.push(messages); capturedOpts.push(opts); return { text: 'Linuxのscreenfetch画面です。', truncated: false }; } },
 });
 assert.equal(capturedOpts[1].reasoningEffort, 'none'); assert.equal(capturedOpts[1].reasoningBudgetTokens, 0); assert.equal(capturedOpts[1].maxTokens, 360);

 await runFastChat({
  goal: 'こんにちは', rawGoal: 'こんにちは', dir: await mkdtemp(join(tmpdir(), 'qwen-vis-textonly-')), workspace,
  config: { workMode: 'chat', contextWindow: 16384, maxTokens: 640, reasoningEffort: 'none', reasoningBudgetTokens: 0, workspaceRoot: root, workspaceId: id, attachments: [], webSearch: false, vision: { analyzer: async () => { throw Error('should not run without images'); } }, ocr: { runner: async () => { throw Error('should not run OCR without images'); } } },
  model: { async chatText(messages, opts) { captured.push(messages); capturedOpts.push(opts); return { text: 'こんにちは！', truncated: false }; } },
 });
 assert.doesNotMatch(captured[2].at(-1).content, /画像補助解析|画像文字起こし補助/);
 assert.equal(capturedOpts[2].reasoningEffort, 'none'); assert.equal(capturedOpts[2].reasoningBudgetTokens, 0); assert.equal(capturedOpts[2].maxTokens, 640);
});

test('detectChatSearchPlan skips implicit entity lookup when images are attached unless explicit search/maps/x', () =>
{
 assert.equal(detectChatSearchPlan('この写真の風景を詳しく教えて', [], { hasImages: true }), null);
 assert.equal(detectChatSearchPlan('この店のGoogleマップの評価を教えて', [], { hasImages: true })?.sources.includes('maps'), true);
 assert.equal(detectChatSearchPlan('この商品について調べて', [], { hasImages: true })?.sources.includes('web'), true);
});

test('formatVisionSummary caps long English caption so YOLOE, denseRegions, and geometry are preserved', () =>
{
 const out = formatVisionSummary({
  ok: true, width: 1024, height: 473, sceneKind: 'photo', caption: 'Long scene caption '.repeat(55),
  yoloeObjects: [{ label: 'card', confidence: 0.81, center: [0.5, 0.2], areaRatio: 0.08 }],
  denseRegions: [{ label: 'mahjong tiles row', center: [0.5, 0.2] }],
  geometry: { shapes: [{ kind: 'rectangle', color: 'white/白', center: [0.5, 0.2] }], arrows: [] },
 }, { label: '/workspace/uploads/test.jpg', maxChars: 950 });
 assert.ok(!out.endsWith('...(省略)'), out);
 assert.match(out, /全体描写:[\s\S]*…/);
 assert.match(out, /検出要素: card 81%\(0\.50,0\.20\)/);
 assert.match(out, /領域詳細: mahjong tiles row\(0\.50,0\.20\)/);
 assert.match(out, /図形・矢印: white\/白四角\(0\.50,0\.20\)/);
});

test('runFastChat reloads past image on visual follow-up turns without re-running vision or web search, and skips on casual thanks', async () =>
{
 const root = await mkdtemp(join(tmpdir(), 'qwen-vis-past-'));
 const id = '00000000-0000-4000-8000-000000000202';
 const workspace = new Workspace({ workspaceRoot: root });
 const wsRoot = await workspace.open(id);
 await mkdir(join(wsRoot, 'uploads'), { recursive: true });
 await writeFile(join(wsRoot, 'uploads', 'mahjong.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
 let visionCalls = 0, ocrCalls = 0, searchCalls = 0;
 const sentImages = [];
 const baseCfg = { workMode: 'chat', workspaceRoot: root, workspaceId: id, attachments: [], pastAttachments: [{ path: 'uploads/mahjong.png', bytes: 8 }], vision: { analyzer: async () => { visionCalls++; return null; } }, ocr: { runner: async () => { ocrCalls++; return { ok: true, text: '' }; } }, searchWeb: async () => { searchCalls++; return { results: [] }; } };
 await runFastChat({
  goal: 'この役わかる？', rawGoal: 'この役わかる？', dir: await mkdtemp(join(tmpdir(), 'qwen-vis-p1-')), workspace,
  config: { ...baseCfg, conversationContext: [{ user: '添付したファイルを確認してください。', assistant: '麻雀のイラストです。' }] },
  model: { async chatText(_m, opts) { sentImages.push(opts.images || []); return { text: '一萬・發・中・白と一筒が見えます。', truncated: false }; } },
 });
 assert.equal(visionCalls, 0); assert.equal(ocrCalls, 0); assert.equal(searchCalls, 0);
 assert.equal(sentImages[0].length, 1);
 assert.equal(sentImages[0][0].path, '/workspace/uploads/mahjong.png');

 await runFastChat({
  goal: 'ありがとう！', rawGoal: 'ありがとう！', dir: await mkdtemp(join(tmpdir(), 'qwen-vis-p2-')), workspace,
  config: { ...baseCfg, conversationContext: [{ user: 'この役わかる？', assistant: '回答' }] },
  model: { async chatText(_m, opts) { sentImages.push(opts.images || []); return { text: 'どういたしまして！', truncated: false }; } },
 });
 assert.equal(sentImages[1].length, 0);
});

