// Model-facing names describe the responsible class and its operation.
// Persistent records and native helpers keep their existing protocol names.
export const toolNames=Object.freeze({
 'workspace.list':'WorkspaceFile.List','workspace.read':'WorkspaceFile.Read','workspace.ocr':'WorkspaceFile.Ocr','workspace.view_image':'WorkspaceFile.ViewImage','workspace.write':'WorkspaceFile.Write','workspace.replace':'WorkspaceFile.Replace','workspace.append':'WorkspaceFile.Append','workspace.run':'WorkspaceShell.Run','workspace.expect':'WorkspaceShell.Expect','workspace.check':'WorkspaceShell.CheckCases','task.dispute':'Task.DisputeCase','workspace.storage':'WorkspaceStorage.SelectTier',
 'local.info':'LocalComputer.Info','local.list':'LocalFile.List','local.read':'LocalFile.Read','local.write':'LocalFile.Write','local.run':'LocalShell.Run','local.expect':'LocalShell.Expect','local.search':'LocalFile.Search','local.create':'LocalFile.Create','local.replace':'LocalFile.Replace','local.insert':'LocalFile.Insert','local.delete_lines':'LocalFile.DeleteLines','local.replace_lines':'LocalFile.ReplaceLines','local.fetch':'LocalFile.FetchFromServer','workspace.fetch':'WorkspaceFile.FetchFromPC',
 'web.search':'Web.Search','text.classify':'TextClassifier.Classify','worker.delegate':'Worker.Delegate','worker.resume':'Worker.Resume','user.ask':'User.Ask','planner.ask':'Planner.Ask','planner.results':'Planner.ReadResults','planner.exception':'Planner.RequestException',
 'desktop.observe':'Desktop.Observe','desktop.click':'Desktop.Click','desktop.type':'Desktop.Type','desktop.key':'Desktop.Key','desktop.scroll':'Desktop.Scroll','finish':'Task.Finish'
});
// C (COLLAB 11-04 21:35): the direct path's names live in their own table (toolNames, tools and every pin on them stay as they were)
export const directToolNames=Object.freeze({'planner.direct':'Planner.DirectWork'});
export const pcControlToolNames=Object.freeze({'desktop.screenshot':'Desktop.Screenshot','desktop.zoom':'Desktop.Zoom','desktop.video':'Desktop.Video','desktop.click_at':'Desktop.ClickAt','desktop.drag':'Desktop.Drag','desktop.hold_key':'Desktop.HoldKey','desktop.sustain':'Desktop.Sustain','desktop.release':'Desktop.Release','desktop.sequence':'Desktop.Sequence'});
const internalNames=Object.fromEntries(Object.entries({...toolNames,...directToolNames,...pcControlToolNames}).map(([internal,publicName])=>[publicName,internal]));
export const internalToolName=name=>internalNames[name]??name;
const publicName=name=>toolNames[name]??directToolNames[name]??pcControlToolNames[name]??name;
const token=/\b(?:workspace|local|web|text|worker|user|planner|desktop|task)\.[a-z_]+(?:\/[a-z_]+)*\b|\bfinish\b/g;
export function namedInstructions(text){return text.replace(token,value=>{
 const [first,...rest]=value.split('/'),namespace=first.split('.')[0];
 return [publicName(first),...rest.map(method=>publicName(namespace+'.'+method))].join(' / ');
});}
// v65 (COLLAB 11-03 06:45): inside a tool result only the tool and toolName keys are named (a breaker's tool, a grant's tool, the rows of
// Planner.ReadResults); free text (content, stdout, stderr, command, text, answer, error ...) is never touched, and a value that is not an
// exact internal name stays as it is
function references(value,direction,key='',inResult=false){
 if(['content','stdout','stderr','command','text','answer'].includes(key)||(!inResult&&key==='result'&&direction!==publicName))return value;
 if(!inResult&&key==='result')return references(value,direction,'',true);
 if(Array.isArray(value))return value.map(item=>references(item,direction,key,inResult));
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([name,item])=>[name,references(item,direction,name,inResult)]));
 return typeof value==='string'&&(inResult?['tool','toolName']:['tool','toolName','localTools','availableTools']).includes(key)?direction(value):value;
}
export const internalToolAction=action=>references(action,internalToolName);
export function modelToolContract(system,user,schema){
 const branches=schema?.oneOf;
 if(!Array.isArray(branches)||!branches.length||branches.some(branch=>typeof branch.properties?.tool?.const!=='string'))return {system,user,schema,named:false};
 const namedSchema=structuredClone(schema);
 for(const branch of namedSchema.oneOf){branch.properties.tool.const=publicName(branch.properties.tool.const);if(branch.properties.toolName?.enum)branch.properties.toolName.enum=branch.properties.toolName.enum.map(publicName);}
 let namedUser=user;try{namedUser=JSON.stringify(references(JSON.parse(user),publicName));}catch{}
 return {system:namedInstructions(system)+'\nツール名はClass.Method形式です。LocalFileは接続中PC、WorkspaceFileは鯖のファイル、LocalShell/WorkspaceShellは各環境のコマンドです。toolには今回のスキーマの名前をそのまま指定します。引数や権限・成功条件は変更されません。',user:namedUser,schema:namedSchema,named:true};
}
