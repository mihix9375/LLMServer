const lines=text=>text===''?[]:text.replaceAll('\r\n','\n').split('\n').slice(0,text.endsWith('\n')?-1:undefined);
// Bounded LCS for the changed region; large replacements remain an accurate, non-minimal diff.
export function fileDiff(before,after,{created=false,omitted}={}){
 if(omitted)return {omitted,created};
 const a=lines(before),b=lines(after);let prefix=0,suffix=0;
 while(prefix<a.length&&prefix<b.length&&a[prefix]===b[prefix])prefix++;
 while(suffix<a.length-prefix&&suffix<b.length-prefix&&a[a.length-1-suffix]===b[b.length-1-suffix])suffix++;
 const n=a.length-prefix-suffix,m=b.length-prefix-suffix,ops=[];
 for(let i=0;i<prefix;i++)ops.push(['context',a[i]]);
 if(n*m<=250000){const width=m+1,table=new Uint32Array((n+1)*width);for(let i=n-1;i>=0;i--)for(let j=m-1;j>=0;j--)table[i*width+j]=a[prefix+i]===b[prefix+j]?1+table[(i+1)*width+j+1]:Math.max(table[(i+1)*width+j],table[i*width+j+1]);let i=0,j=0;while(i<n||j<m){if(i<n&&j<m&&a[prefix+i]===b[prefix+j]){ops.push(['context',a[prefix+i++]]);j++;}else if(i<n&&(j===m||table[(i+1)*width+j]>=table[i*width+j+1]))ops.push(['remove',a[prefix+i++]]);else ops.push(['add',b[prefix+j++]]);}}
 else{for(let i=prefix;i<a.length-suffix;i++)ops.push(['remove',a[i]]);for(let i=prefix;i<b.length-suffix;i++)ops.push(['add',b[i]]);}
 for(let i=a.length-suffix;i<a.length;i++)ops.push(['context',a[i]]);
 let oldLine=1,newLine=1;const rows=ops.map(([kind,text])=>({kind,text,...(kind!=='add'?{oldLine:oldLine++}:{}),...(kind!=='remove'?{newLine:newLine++}:{})}));
 const changed=rows.flatMap((row,i)=>row.kind==='context'?[]:[i]);const added=rows.filter(r=>r.kind==='add').length,removed=rows.filter(r=>r.kind==='remove').length;
 const spans=[];for(const i of changed){const start=Math.max(0,i-3),end=Math.min(rows.length,i+4);const last=spans.at(-1);if(last&&start<=last.end)last.end=end;else spans.push({start,end});}
 let budget=24000,count=0,truncated=false;const hunks=[];
 for(const {start,end} of spans){if(count>=160||budget<=0){truncated=true;break;}const original=rows.slice(start,end),saved=[];for(const row of original){if(count>=160||budget<=0){truncated=true;break;}let text=row.text;if(text.length>budget){let cut=budget;if(cut&&text.charCodeAt(cut-1)>=0xd800&&text.charCodeAt(cut-1)<=0xdbff)cut--;text=text.slice(0,cut);truncated=true;}saved.push({...row,text});budget-=text.length;count++;}const old=original.filter(r=>r.kind!=='add'),next=original.filter(r=>r.kind!=='remove');hunks.push({oldStart:old[0]?.oldLine??Math.max(0,(rows[start]?.newLine||1)-1),oldCount:old.length,newStart:next[0]?.newLine??Math.max(0,(rows[start]?.oldLine||1)-1),newCount:next.length,lines:saved});}
 return {created,added,removed,hunks,truncated,newlineChanged:before.endsWith('\n')!==after.endsWith('\n')};
}
export function normalizeEdit(output){if(!output?.edit)return output;const {edit,...rest}=output;return {...rest,diff:fileDiff(edit.before||'',edit.after||'',edit)};}
