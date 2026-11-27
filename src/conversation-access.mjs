import {isIP} from 'node:net';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {saveJson} from './engine.mjs';

export function normalizeIp(input){
 if(typeof input!=='string'||input!==input.trim()||!isIP(input))throw Object.assign(Error('有効なIPv4またはIPv6アドレスを指定してください'),{status:400});
 if(input.toLowerCase().startsWith('::ffff:')&&isIP(input.slice(7))===4)return input.slice(7);
 return isIP(input)===6?new URL('http://['+input+']/').hostname.slice(1,-1):input;
}
const denied=()=>Object.assign(Error('このIPにはチャットへのアクセス権がありません'),{status:403});
export class ConversationAccess{
 constructor(config){
  this.enabled=!!config.historyAccess?.enabled;
  this.ownerOnly=!!config.historyAccess?.ownerOnly;
  const raw=[...(config.historyAccess?.ownerIps||[]),...(config.historyAccess?.ownerIp?[config.historyAccess.ownerIp]:[])];
  this.ownerIps=new Set(this.enabled?raw.map(normalizeIp):[]);
  this.ownerIp=this.enabled?(config.historyAccess?.ownerIp?normalizeIp(config.historyAccess.ownerIp):[...this.ownerIps][0]||null):null;
  this.file=join(config.dataDir||'.','conversation-access.json');
  this.policies={};
  this.writes=Promise.resolve();
 }
 async init(conversations=[]){if(!this.enabled)return;try{const saved=JSON.parse(await readFile(this.file,'utf8'));this.policies=saved.policies||{};for(const policy of Object.values(this.policies)){normalizeIp(policy.ownerIp);for(const ip of [...(policy.members||[]),...(policy.readers||[])])normalizeIp(ip);}}catch(e){if(e.code!=='ENOENT')throw e;}
  let changed=false;for(const chat of conversations)if(!this.policies[chat.id]){this.policies[chat.id]={ownerIp:this.ownerIp,members:[],readers:[]};changed=true;}if(changed)await this.persist();
 }
 persist(){const snapshot={version:1,policies:structuredClone(this.policies)};this.writes=this.writes.catch(()=>{}).then(()=>saveJson(this.file,snapshot));return this.writes;}
 async claim(id,ip=this.ownerIp){if(!this.enabled||this.policies[id])return;this.policies[id]={ownerIp:normalizeIp(ip),members:[],readers:[]};await this.persist();}
 identity(req){const ip=normalizeIp(req.socket.remoteAddress);return {ip,system:!req.socket.encrypted&&['127.0.0.1','::1'].includes(ip)};}
 role(id,identity){if(!this.enabled||identity.system)return 'owner';const p=this.policies[id];if(!p)return null;if(p.ownerIp===identity.ip||(this.ownerIps.has(p.ownerIp)&&this.ownerIps.has(identity.ip)))return 'owner';if(p.members.includes(identity.ip))return 'member';if(p.readers.includes(identity.ip))return 'content';return null;}
 require(id,identity,{write=false,owner=false}={}){const role=this.role(id,identity);if(!role||(write&&role==='content')||(owner&&role!=='owner'))throw denied();return role;}
 admin(identity){return !this.enabled||identity.system||this.ownerIps.has(identity.ip)||identity.ip===this.ownerIp;}
 policy(id,identity){this.require(id,identity,{owner:true});return structuredClone(this.policies[id]||{ownerIp:null,members:[],readers:[]});}
 async share(id,identity,{ip,mode,remove=false}){this.require(id,identity,{owner:true});ip=normalizeIp(ip);if(!['member','content'].includes(mode))throw Error('共有方法はmemberまたはcontentを指定してください');const p=this.policies[id];if(!p)throw Error('Conversation access policy missing');if(ip===p.ownerIp)throw Error('所有者IPは変更できません');p.members=p.members.filter(value=>value!==ip);p.readers=p.readers.filter(value=>value!==ip);if(!remove)p[mode==='member'?'members':'readers'].push(ip);await this.persist();return this.policy(id,identity);}
 projectJob(job,identity){const role=this.require(job.conversationId||job.id,identity);if(role!=='content')return {...job,accessRole:role};
  const row={id:job.id,conversationId:job.conversationId||job.id,title:job.title,goal:job.goal,status:job.status,createdAt:job.createdAt,modelName:job.modelName,accessRole:'content',readOnly:true};
  if(job.partialAnswer){row.partialAnswer=job.partialAnswer;row.partialAnswerRevision=job.partialAnswerRevision||0;}
  if(job.result?.review)row.result={review:{final_answer:job.result.review.final_answer||''}};
  const question=q=>({id:q.id,text:q.text,options:q.options||[],answer:q.answer,model:q.model});
  if(job.question)row.question=question(job.question);if(job.questionHistory)row.questionHistory=job.questionHistory.map(question);
  if(job.interruptions)row.interruptions=job.interruptions.map(({id,text,createdAt,afterStep})=>({id,text,createdAt,afterStep}));
  return row;
 }
 projectConversation(chat,identity){const role=this.require(chat.id,identity);return {...chat,accessRole:role,readOnly:role==='content',jobs:chat.jobs.map(job=>this.projectJob(job,identity))};}
 list(rows,identity){return rows.filter(row=>this.role(row.id,identity)).map(row=>({...row,accessRole:this.role(row.id,identity),readOnly:this.role(row.id,identity)==='content'}));}
}
