// llama.cpp 620d222 (the 27B) silently stops enforcing a response_format whose schema has regex `pattern`s: the worker.delegate
// schema has 13 (ids ^[a-zA-Z][a-zA-Z0-9_-]{0,47}$, role/adapter ^[a-z][a-z0-9-]{0,47}$), and with them the 27B wrote keys the schema
// forbids and left out required ones (0/6); without them the same schema is enforced (6/6). verification/v50-grammar-finding.json.
// The schema sent to the model drops `pattern`; a pattern that is only character classes with a count keeps the count as
// minLength/maxLength (^[a][b]{0,47}$ -> 1..48, ^[A-Za-z0-9_-]{1,24}$ -> 1..24).
// The harness still checks ids (validateDelegation), roles and adapters (workerPlan, worker-display) after the answer.
const lengthOf=pattern=>{let m=/^\^\[[^\]]+\]\[[^\]]+\]\{0,(\d+)\}\$/.exec(pattern);if(m)return [1,Number(m[1])+1];m=/^\^\[[^\]]+\]\{(\d+),(\d+)\}\$/.exec(pattern);return m?[Number(m[1]),Number(m[2])]:null;};
export function grammarSchema(node){
 if(Array.isArray(node))return node.map(grammarSchema);
 if(!node||typeof node!=='object')return node;
 const out={};
 for(const [key,value] of Object.entries(node)){
  if(key==='properties'&&value&&typeof value==='object'&&!Array.isArray(value))out.properties=Object.fromEntries(Object.entries(value).map(([name,schema])=>[name,grammarSchema(schema)]));
  else if(key==='pattern'&&typeof value==='string'){const length=lengthOf(value);if(length){out.minLength??=node.minLength??length[0];out.maxLength??=node.maxLength??length[1];}}
  else out[key]=grammarSchema(value);
 }
 return out;
}
