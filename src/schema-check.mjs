// v50b: the 27B's JSON grammar can silently stop applying (llama.cpp 620d222 fell back to plain JSON for the v50 contract
// schema: v50 A/B new-b-1). The harness checks each JSON-mode answer against the schema it asked for and records what does not
// match (trace stage schema:mismatch), so a schema the server cannot enforce is seen instead of only showing up as odd plans.
/** Up to `limit` problems of value against schema: missing required keys, keys the schema forbids, wrong types, enum and const misses. */
export function schemaProblems(value,schema,path='$',limit=12,out=[]){
 if(out.length>=limit||!schema||typeof schema!=='object')return out;
 const add=text=>{if(out.length<limit)out.push(path+': '+text);};
 if(schema.oneOf){const fits=schema.oneOf.map(branch=>schemaProblems(value,branch,path,limit,[]));const best=fits.reduce((a,b)=>b.length<a.length?b:a,fits[0]??[]);if(fits.some(list=>!list.length))return out;for(const item of best)if(out.length<limit)out.push(item);return out;}
 if(schema.const!==undefined&&value!==schema.const){add('not '+JSON.stringify(schema.const));return out;}
 if(schema.enum&&!schema.enum.includes(value)){add('not one of '+schema.enum.join('/'));return out;}
 if(schema.type==='object'){
  if(!value||typeof value!=='object'||Array.isArray(value)){add('not an object');return out;}
  for(const key of schema.required||[])if(!Object.hasOwn(value,key))add('missing '+key);
  for(const [key,item] of Object.entries(value)){if(schema.properties?.[key])schemaProblems(item,schema.properties[key],path+'.'+key,limit,out);else if(schema.additionalProperties===false)add('extra '+key);}
 }else if(schema.type==='array'){
  if(!Array.isArray(value)){add('not an array');return out;}
  if(value.length<(schema.minItems??0)||value.length>(schema.maxItems??Infinity))add('length '+value.length);
  if(schema.items)value.forEach((item,i)=>schemaProblems(item,schema.items,path+'['+i+']',limit,out));
 }else if(schema.type==='string'){if(typeof value!=='string')add('not a string');
  // v63.5-3 (review measure-3): a string past its bounds (an unenforced maxLength is seen here, as an unenforced type is)
  else if(value.length<(schema.minLength??0)||value.length>(schema.maxLength??Infinity))add('length '+value.length);}
 else if(schema.type==='boolean'&&typeof value!=='boolean')add('not a boolean');
 else if(['integer','number'].includes(schema.type)&&typeof value!=='number')add('not a number');
 return out;
}
