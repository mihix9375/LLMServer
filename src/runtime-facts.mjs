import {workerPlan} from './worker-plan.mjs';
// Describe the actual resolver, rather than teaching a second selection policy.
export function workerRuntimeFacts(profile,defaultAdapter=profile.defaultAdapter??'none',loaded=[]){
 const roles={};
 for(const role of Object.keys(profile.roleAdapters||{})){
  try{const plan=workerPlan({role},profile,defaultAdapter,loaded);roles[role]={adapters:plan.adapters.length?plan.adapters:['none'],scales:Object.fromEntries(plan.adapters.map(name=>[name,profile.adapters[name].scale])),toolProtocol:plan.adapters.some(name=>profile.adapters[name].toolProtocol==='native')?'native':'json',source:plan.adapterSelection.source};}
  catch(error){roles[role]={error:error.message};}
 }
 const candidates=[...new Set([...Object.values(profile.roleAdapters||{}).flat(),...Object.values(profile.phaseAdapters||{}).flat()])];
 return {model:profile.model,contextWindow:profile.contextWindow,defaultMaxTokens:profile.maxTokens,temperature:profile.temperature,
  defaultInputBudget:profile.contextWindow-profile.maxTokens-64,contextBudget:{total:profile.contextWindow,safetyMargin:64,reservedOutput:profile.maxTokens,inputWith8192Output:Math.max(0,profile.contextWindow-8192-64),canReserve8192Output:8192+64<profile.contextWindow},outputBudgetRule:'入力上限=contextWindow-maxTokens-64（安全余白）。maxTokensは入出力合計のcontextWindow内で予約します。8192へ増やすと入力に使える枠は減ります。実行時間やメモリー負荷が不変とは保証できません。',
  execution:{configured:'sequential',sharedWeights:true,hardwareParallelCapacity:'not measured',rule:'順次実行は現在のスケジューラーの実装です。同じ重みで複数の推論コンテキストを扱う設計もあり得ますが、現構成での並列化やVRAM容量は未検証です。'},
  effectiveRoles:roles,unregisteredCandidates:candidates.filter(name=>name!=='none'&&!profile.adapters?.[name]),
  adapterRule:'低いscaleだけを根拠に低品質・不安定とは断定しません。登録だけで能力向上は保証されず、ベース互換・非ゼロの学習重み・担当作業での検証が必要です。',
  selectionRule:'明示worker.adapters/task.adapterが最優先。担当別候補がある場合はそれを使い、ない場合は工程別候補。その後に既定値/none。全担当が同じLoRAとは限りません。'};
}
// v58: one line for the 8B worker and the planner when workspace commands run in the Linux image (src/linux-rootfs.mjs); the agent
// adds it as input.workspaceImage only then. The tool list is the one scripts/build-linux-rootfs.sh installs. Not in the advisor text.
// v64-1 (COLLAB 11-02 03:12 §4): the -static rule and the missing file / xxd are image facts, so the 8B and the planner both read them.
// rootfs-v2 (COLLAB 11-05 01:0x): the image has file and xxd (ubuntu-resolute-20261105); the facts name them instead of saying they are missing.
export function imageFacts({label},nodeVersion=process.versions.node){return 'workspaceのコマンドは'+label+'のイメージで動きます（gcc/g++、clang、cmake、ninja、gdb、python3、git、mingw-w64 x86_64、file、xxd。nodeはフレームワークのv'+nodeVersion.split('.')[0]+'）。ネットワークなし（apt install・pip install・curl は使えません）。成果物は /workspace に置きます。/workspace の外への書き込みは作業場を開いている間だけ残ります（質問や中断をはさむと消えます）。'
 +'Windows 向けの exe は x86_64-w64-mingw32-g++ … -static で作ります（-static が無いと MinGW の DLL が要り、ほかの PC では起動しません。-static-libgcc -static-libstdc++ でも libwinpthread-1.dll が残ります）。確かめは x86_64-w64-mingw32-objdump -p X.exe | grep "DLL Name" で、libstdc++-6.dll・libgcc_s_seh-1.dll・libwinpthread-1.dll が無ければ良い形です。exe の種類は file X.exe、中身の頭は xxd -l 64 で見ます。';}
