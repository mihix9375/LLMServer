// Persist the actual assignment and adapter with each task, including queued tasks.
export function workerRole(task){
 const title=String(task.title||'実作業'),given=String(task.role||'');
 const role=/^[a-z][a-z0-9-]{0,47}$/.test(given)?given:
  /テスト|検証|test/i.test(title)?'tester':/レビュー|review/i.test(title)?'reviewer':
  /調査|検索|research/i.test(title)?'researcher':/実装|作成|修正|build|cod|compile|コンパイル/i.test(title)?'coder':'worker';
 return role;
}
export function workerAssignment(task,profile,defaultAdapter='none') {
 const role=workerRole(task);
 if(task.assignee!==undefined&&(typeof task.assignee!=='string'||!task.assignee.trim()||task.assignee.length>40||/[\r\n\x00-\x1f\x7f]/.test(task.assignee)))throw Error('Invalid worker assignee');
 return {role,model:profile.name,adapter:task.adapter??defaultAdapter,
  ...(task.assignee!==undefined?{assignee:task.assignee.trim()}:{}),
  ...(task.adapterSelection?{adapterSelection:task.adapterSelection}:{}),
  ...(task.id?{taskId:task.id,component:task.component,target:task.target,phase:task.phase,dependsOn:task.dependsOn}:{}),
  instruction:String(task.instruction||''),acceptance:String(task.acceptance||'')};
}
