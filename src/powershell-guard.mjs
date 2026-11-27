// The PC helper runs PowerShell 7 (pwsh) when available, falling back to Windows PowerShell 5.1 (powershell.exe).
// PowerShell 5.1 lacks && / || chain operators and defaults to UTF-16LE / ANSI writes; PowerShell 7 supports both and defaults to UTF-8.
export function isPowerShell7(localEnvironment){
 if(!localEnvironment||typeof localEnvironment!=='object')return false;
 const major=Number(localEnvironment.shellMajor);
 if(Number.isFinite(major)&&major>=7)return true;
 const shell=String(localEnvironment.shell??'');
 return /pwsh|powershell\s*[7-9]\b|powershell\s*[1-9]\d+|powershell\s*core/i.test(shell);
}
export function findChainOperator(command){
 const s=String(command??'');let quote=null,here=null,block=false;
 for(let i=0;i<s.length;i++){
  const c=s[i],n=s[i+1];
  if(here){if(c==='\n'&&n===here&&s[i+2]==='@'){here=null;i+=2;}continue;}
  if(block){if(c==='#'&&n==='>'){block=false;i++;}continue;}
  if(quote==="'"){if(c==="'"){if(n==="'")i++;else quote=null;}continue;}
  if(quote==='"'){if(c==='`')i++;else if(c==='"'){if(n==='"')i++;else quote=null;}continue;}
  if(c==='`'){i++;continue;}
  if(c==='<'&&n==='#'){block=true;i++;continue;}
  if(c==='#'&&(i===0||/[\s;|(){}]/.test(s[i-1]))){const end=s.indexOf('\n',i);if(end<0)return null;i=end;continue;}
  if(c==='@'&&(n==="'"||n==='"')){const end=s.indexOf('\n',i);if(end>=0&&/^[ \t]*\r?$/.test(s.slice(i+2,end))){here=n;i=end-1;continue;}}
  if(c==="'"||c==='"'){quote=c;continue;}
  if((c==='&'||c==='|')&&n===c)return {operator:c+c,index:i};
 }
 return null;
}
export function chainOperatorResult(command,localEnvironment){
 if(isPowerShell7(localEnvironment))return null;
 const found=findChainOperator(command);if(!found)return null;
 return {error:`Windows PowerShell 5.1 では ${found.operator} を使えません（${found.index+1}文字目）。PCでは何も実行していません。前のコマンドが成功した時だけ続けるには「A; if ($?) { B }」、失敗した時は「A; if (-not $?) { B }」と書き、ネイティブコマンドの結果は $LASTEXITCODE で確認してください。`,executed:false,code:'PS51_CHAIN_OPERATOR',operator:found.operator,index:found.index};
}
// PowerShell 5.1 writes UTF-16LE with Out-File, > and >>, and ANSI with Set-Content/Add-Content, unless -Encoding is given;
// g++ then reads garbage (97bdb4d5: a UTF-16 snake.h made g++ print over 1 MiB six times). Replay of 233 past local.run
// commands: the causing command is refused, no other (harness-analysis-20261025/scripts/psscan.mjs). ':' is a path character so that
// > C:\proj\a.txt is caught too (found by Qwen27, v49-discussion-3; the same 233 commands give the same verdicts, v49-h7-scan.json).
const textWrite=/\b(Out-File|Set-Content|Add-Content)\b|(^|[^\w>-])>{1,2}\s*['"]?[\w.:\\/-]+\.(h|hpp|c|cpp|cs|js|mjs|py|txt|md|json|html|css)\b/i;
const explicitEncoding=/-Encoding\s+(utf8|utf-8|UTF8NoBOM|ascii)|UTF8Encoding|WriteAll(Text|Lines)\(|\[Text\.Encoding\]|\[System\.Text\.Encoding\]/i;
export function encodingResult(command,localEnvironment){
 if(isPowerShell7(localEnvironment))return null;
 const text=String(command??'');if(!textWrite.test(text)||explicitEncoding.test(text))return null;
 return {error:'Windows PowerShell 5.1 の Out-File・>・>> は UTF-16、Set-Content・Add-Content は ANSI でファイルを書くので、g++ などが読めないファイルになります。PCでは何も実行していません。Set-Content -Encoding utf8（追記は Add-Content -Encoding utf8）で書いてください。',executed:false,code:'ENCODING_REQUIRED'};
}
