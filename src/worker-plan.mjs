import {checkAdapter} from './adapters.mjs';
import {workerRole} from './worker-display.mjs';
export function workerPlan(task,base,defaultAdapter='none',loaded){
 const spec=task.worker??{};if(!spec||typeof spec!=='object'||Array.isArray(spec))throw Error('Invalid worker composition');
 for(const key of Object.keys(spec))if(!['name','model','adapters','contextWindow','maxTokens','temperature'].includes(key))throw Error('Unknown worker composition field: '+key);
 if(spec.model!==undefined&&spec.model!==base.model)throw Error('Worker model is not registered: '+spec.model);
 if(spec.name!==undefined&&!/^[a-z][a-z0-9-]{0,47}$/.test(spec.name))throw Error('Invalid worker name');
 const profile={...base};for(const key of ['contextWindow','maxTokens','temperature'])if(spec[key]!==undefined)profile[key]=spec[key];
 if(!Number.isInteger(profile.contextWindow)||profile.contextWindow<2048||profile.contextWindow>base.contextWindow)throw Error('Worker context exceeds loaded model capacity');
 if(!Number.isInteger(profile.maxTokens)||profile.maxTokens<128||profile.maxTokens>8192||profile.maxTokens+256>=profile.contextWindow)throw Error('Invalid worker output budget');
 if(task.phase==='implement'&&base.maxTokens>=2048&&profile.maxTokens<2048)throw Error('実装担当には2048以上の生成トークンを指定してください。通常は既定値を使います');
 if(!Number.isFinite(profile.temperature)||profile.temperature<0||profile.temperature>2)throw Error('Invalid worker temperature');
 const role=spec.name??workerRole(task),rolePreferences=base.roleAdapters?.[role],preferences=rolePreferences??base.phaseAdapters?.[task.phase];let names=spec.adapters??[task.adapter??defaultAdapter],adapterSelection;
 if(spec.adapters===undefined&&task.adapter===undefined&&defaultAdapter!=='none'&&preferences?.length){
  const candidates=[...new Set([...preferences,defaultAdapter,'none'])],unavailable=[];
  const selected=candidates.find(name=>{if(name==='none')return true;const row=base.adapters?.[name];if(!row){unavailable.push({name,reason:'未登録'});return false;}checkAdapter(base,name);if(row.scale===0){unavailable.push({name,reason:'適用倍率0'});return false;}if(loaded&&loaded.filter(item=>item.path===row.path&&Number.isSafeInteger(item.id)&&item.id>=0).length!==1){unavailable.push({name,reason:'未ロードまたは重複'});return false;}return true;});
  names=[selected];adapterSelection={source:rolePreferences?'role':'phase',role,...(!rolePreferences?{phase:task.phase}:{}),preferred:preferences,selected,unavailable,reason:role+'のLoRA: '+selected+(unavailable.length?'（'+unavailable.map(row=>row.name+': '+row.reason).join('、')+'）':'')};
 }else adapterSelection={source:spec.adapters!==undefined||task.adapter!==undefined?'explicit':'default',role,reason:role+'のLoRA: '+(Array.isArray(names)&&names.length?names.join('+'):'none')};
 if(!Array.isArray(names)||names.length>64||new Set(names).size!==names.length||names.includes('none')&&names.length>1)throw Error('Invalid worker adapter combination');
 for(const name of names)checkAdapter(base,name);
 const adapters=names.filter(name=>name!=='none');
 return {profile,role,adapters,adapterLabel:adapters.join('+')||'none',adapterSelection};
}
