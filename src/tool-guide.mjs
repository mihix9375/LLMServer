import {toolNames,directToolNames} from './tool-names.mjs';
// One source for every model-facing tool explanation (8B native descriptions,
// JSON-protocol prompts, the 27B planner and advisor) and for verification/TOOLS-for-AI.md.
// Each call renders only the tools its schema offers.
const card=(call,use,rules='')=>({call,use,rules});
export const toolCards=Object.freeze({
 'workspace.list':card('WorkspaceFile.List(path)','List one folder of the Linux server workspace (up to 200 entries).','path is relative to the workspace root; "." is the root.'),
 'workspace.read':card('WorkspaceFile.Read(path)','Read a whole UTF-8 text file (up to 64 KiB) from the server workspace.','Once read, do NOT read the same file again: immediately proceed to edit (WorkspaceFile.Replace, WorkspaceFile.Append, WorkspaceFile.Write), run a command (WorkspaceShell.Run), or finish (Task.Finish). For a bigger file print a range with WorkspaceShell.Run, e.g. sed -n \'100,200p\' file.'),
 'workspace.ocr':card('WorkspaceFile.Ocr(path, pages)','Extract Japanese/English text from an image or PDF inside the server workspace.','Supports png/jpg/webp/bmp/tiff/gif and pdf. Pass pages="" for images or default PDF pages (1-5), or "6-10" for specific PDF pages.'),
 'workspace.view_image':card('WorkspaceFile.ViewImage(path)','Load an image file (png/jpg/webp/bmp/gif) from the server workspace into 27B Vision so you can see it on the next step.','Pass a path inside /workspace (e.g. "uploads/photo.png"). For exact text recognition or PDFs, use WorkspaceFile.Ocr.'),
 'workspace.write':card('WorkspaceFile.Write(path, text)','Write the ENTIRE file on the server (created if absent, up to 64 KiB).','For partial edits or appending to an existing file, prefer WorkspaceFile.Replace or WorkspaceFile.Append instead of rewriting the whole file. If you use Write on an existing file, send all of its current content with your change.'),
 'workspace.replace':card('WorkspaceFile.Replace(path, oldText, newText)','Replace the one place where oldText occurs in a server file (up to 64 KiB).','Use this for partial edits on the server instead of rewriting the whole file with Write. oldText must match one place in the file (any "7 | " line-number prefixes are stripped automatically).'),
 'workspace.append':card('WorkspaceFile.Append(path, text)','Append text to the end of a server file (created if absent, up to 64 KiB).','Use this to add functions, exports, or lines to the end of a server file without risking shrinking or truncating existing content.'),
 'workspace.run':card('WorkspaceShell.Run(path, command)','Run bash on the Linux server: g++, git, node; no network.','path is the working folder ("."), not a file. Limit 120 s; output over 1 MiB stops the command, so pipe long output through head. Exit code 0 means success, with or without output. A Windows .exe (windows.h, conio.h) is built with x86_64-w64-mingw32-g++ ... -static (a link without -static is refused) and runs only on the PC. Never cut or rewrite the code under test just to make a check pass.'),
 'workspace.expect':card('WorkspaceShell.Expect(path, cases, match)','Run up to 8 commands on the server and compare exit code and output with the REQUEST.','Expected values come from the request, not from an earlier run. One case per rule (example, each range end, threshold, bad input); why = the rule. stdin = the program\'s standard input as text, with real line breaks. For a function in a module, print its value: node --input-type=module -e "import {f} from \'./m.mjs\'; console.log(f(1))"; a thrown error goes to stderr with a stack trace. match (required): trimEnd (usual; ignores trailing spaces and newlines), exact only when the request fixes them, contains = substring. A mismatch returns pass=false and the first differing line; it is not a tool error. Use it instead of if/[ ]/$? checks in Run.'),
 'workspace.storage':card('WorkspaceStorage.SelectTier(tier)','Move the workspace between SSD (default) and NVMe.','Use "nvme" only for heavy disk I/O, then switch back to "ssd".'),
 'local.info':card('LocalComputer.Info()','Show the connected Windows PC and its work folder.','Only when localEnvironment is missing or the PC looks disconnected.'),
 'local.list':card('LocalFile.List(path, includeHidden)','List one folder on the Windows PC.','"." is the PC work folder (localEnvironment.workspaceRoot), not /workspace.'),
 'local.read':card('LocalFile.Read(path, startLine, lineCount)','Read up to 400 lines of a PC text file. Returns revision and totalLines.','Each line is shown as "7 | int x;": the "7 | " is display only, not in the file. Its revision and totalLines stay valid until the file changes. Once read, do NOT read the same file again: immediately proceed to edit (LocalFile.Replace / ReplaceLines), run (LocalShell.Run), or finish (Task.Finish).'),
 'local.search':card('LocalFile.Search(path, query, filePattern, recursive)','Find lines that contain a literal text in PC files.','filePattern is a file name pattern such as *.cpp; query is plain text, not a regex.'),
 'local.create':card('LocalFile.Create(path, text)','Create a file that does NOT exist yet (up to 64 KiB).','Use it only for a file you know is absent (not shown by List or an earlier result). It never overwrites: on FILE_EXISTS, Read the file and rewrite it with ReplaceLines(1, totalLines, full content). Never delete a file to create it again.'),
 'local.replace':card('LocalFile.Replace(path, revision, oldText, newText)','Replace the one place where oldText occurs.','oldText is raw file text: NEVER include the "7 | " line-number prefix from Read (for "7 | int x;" pass "int x;"). It must match one place; if not, include neighbouring lines. To rewrite the whole file, use LocalFile.Write or LocalFile.ReplaceLines(1, totalLines, text).'),
 'local.insert':card('LocalFile.Insert(path, revision, line, position, text)','Insert text before or after a 1-based line.','position is "before" or "after"; to append, use line=totalLines, position="after". A successful insert returns the new revision and totalLines.'),
 'local.delete_lines':card('LocalFile.DeleteLines(path, revision, startLine, deleteCount)','Delete deleteCount lines from startLine.','deleteCount is a number of lines, not an end line.'),
 'local.replace_lines':card('LocalFile.ReplaceLines(path, revision, startLine, deleteCount, text)','Replace deleteCount lines from startLine with text.','This is how to overwrite an existing PC file: startLine=1, deleteCount=totalLines of your latest Read, text=the complete new file.'),
 'local.write':card('LocalFile.Write(path, text)','Whole-file write on the PC (creates or overwrites up to 64 KiB).','Use when replacing the entire file content at once; for partial edits prefer LocalFile.Replace or ReplaceLines.'),
 'local.run':card('LocalShell.Run(path, command, timeoutSeconds)','Run Windows PowerShell 5.1 on the PC.','IMPORTANT: path is ALWAYS the working folder (usually "."), NEVER a filename like "script.py" or "app.exe". Put the filename inside command (e.g. path=".", command="python script.py"). No && or ||: use ; or new lines and check $LASTEXITCODE after each native program. Write source files only with the LocalFile tools: no PowerShell writes, no Remove-Item to recreate (converting an encoding is the exception). Logs and results a command writes need -Encoding utf8 (Set-Content, Add-Content, Out-File), never > or >>; otherwise PowerShell 5.1 writes UTF-16 or ANSI and g++ fails. PowerShell does not turn \\n into a new line (use separate lines or "`n" in double quotes). Start-Process exit 0 only means it launched. Never change the files under test just to make a check pass. timeoutSeconds 120 by default, 3600 at most.'),
 // v63.4 §3 (design §3.2, §3.3)
 'workspace.check':card('WorkspaceShell.CheckCases()','Run all of the 27B\'s cases (C1...) for this task, written by the 27B from the request.','You cannot change these cases. Run them first, and again after every change to the program. A failed case returns the first difference: fix the program, or end with achieved=false reporting expected and actual, or use Task.DisputeCase if the case contradicts the request.'),
 'task.dispute':card('Task.DisputeCase(case, quote, kind, explanation)','Ask the 27B to judge one of its cases that failed in the latest CheckCases and seems to contradict the request.','quote = the request text (delegatedContext.request) or the task instruction it contradicts, copied. kind = presentation (only number display, spaces or letter case differ), contradicts_request (the request states another value) or other. Not for a case the program can be fixed to pass.'),
 'local.expect':card('LocalShell.Expect(path, cases, match)','The same check on the PC with PowerShell commands.','stdin reaches the first program as UTF-8 lines with CRLF. No && or ||.'),
 'web.search':card('Web.Search(text)','DuckDuckGo titles, URLs and snippets.','Cite the URLs; you have not read the linked pages.'),
 'text.classify':card('TextClassifier.Classify(text, context)','Genre, sentiment, emotion and intent of a text.'),
 'desktop.observe':card('Desktop.Observe()','List the UI elements of the allowed window (no image).','Observe again before each click, type, key or scroll.'),
 'desktop.click':card('Desktop.Click(element)','Click an element number from the latest Observe.'),
 'desktop.type':card('Desktop.Type(text)','Type into the focused element.','Never into protected fields.'),
 'desktop.key':card('Desktop.Key(key)','Press a key such as ENTER or TAB.'),
 'desktop.scroll':card('Desktop.Scroll(amount)','Scroll by -5 to 5.'),
 'planner.ask':card('Planner.Ask(text)','Ask the 27B planner about an unclear design or requirement.','A failed tool result carries a fix: change the call as it says (do not repeat the same call) before asking. Say what you tried and the exact error.'),
 'user.ask':card('User.Ask(text, options)','Ask the user and wait for the answer.','Only for decisions that belong to the user; options=[] for a free answer. Never put the final report here.'),
 'finish':card('Task.Finish(answer, achieved)','Report the result and stop.','Use executionEvidence for what ran. achieved=false, with what is missing, when any requirement is unmet.'),
 'worker.delegate':card('Worker.Delegate(design, tasks, maxSteps)','Give the work to 8B workers as one plan.','Each task: its own files, inputs and outputs, a checkable acceptance and the target (local = Windows PC, workspace = Linux server).'),
 'worker.resume':card('Worker.Resume(taskId, text)','Restart one failed worker task with a concrete fix.','Read why it failed first (plannerSupport or Planner.ReadResults). The same request in other words is not a fix. The harness refuses a 4th resume with the same failure (RESUME_STALLED): then redesign, ask the user or finish with achieved=false.'),
 'planner.results':card('Planner.ReadResults(taskIds, startIndex)','Read the full records of up to 4 worker tasks.','Use it when plannerSupport shows only a summary of a failure.'),
 // v64-1 (COLLAB 11-02 03:12 §1): offered only when the PC helper speaks protocol 3, and only toward the task's own side
 'workspace.fetch':card('WorkspaceFile.FetchFromPC(path, to, overwrite)','Copy one file (any bytes, up to 8 MiB) from the PC into the server workspace; size and SHA-256 are checked on arrival.','path = the PC file (relative to the PC workspace); to = the server path relative to the workspace ("" = the same name); overwrite=false refuses an existing file. Use it instead of reading a file and writing its text again.'),
 'local.fetch':card('LocalFile.FetchFromServer(path, to, overwrite)','Copy one file (any bytes, up to 8 MiB, e.g. a built .exe) from the server workspace to the PC; size and SHA-256 are checked on arrival.','path = the server file relative to /workspace; to = the PC path relative to the PC workspace ("" = the same name); overwrite=false refuses an existing file, overwrite=true reports the replaced one. A copied .exe comes with the DLLs it imports (pe).'),
 // v67: the tiny limits are stated (before v67 they appeared only in a refusal; planner-policy.mjs consumeException)
 'planner.exception':card('Planner.RequestException(purpose, toolName, reason)','Allow yourself one direct operation.','tiny: once per job, one operation (a write up to 512 characters or 5 deleted lines; one command up to 120 characters, no ; | & < > or newline, stopped after 10 s); an operation refused for its size still uses the tiny up. worker_blocked: one helping action after a worker failed. final_review: a read-only check after the workers succeeded.')
});
// C (COLLAB 11-04 21:35): the card of the direct path's tool, in its own table (the 27B's usage text is the card paragraph of direct-path.mjs)
export const directCards=Object.freeze({
 'planner.direct':card('Planner.DirectWork(kind, files, writeChars, target, whySmall)','Do one very small job yourself, once per job, inside the harness limits (nothing delegated or run before it).','kind = inspect | search | copy | create | edit; files = the paths you write or copy (up to 2); writeChars = characters you expect to write; target = workspace (create and edit write the server /workspace only; a PC file is a copy or a Worker.Delegate with target=local); whySmall = why it cannot be split. create and edit run the cases the harness made before they count as done.')
});
export const pcControlCards=Object.freeze({
 'desktop.screenshot':card('Desktop.Screenshot()','Capture the allowed window screenshot and load it into 27B Vision so you can see the screen on the next step.','Use initially or when only a static frame is needed; action tools already attach a before/after video + latest image automatically.'),
 'desktop.zoom':card('Desktop.Zoom(x, y, w, h)','Crop and upscale a normalized region (x, y top-left; w, h size in 0.0-1.0) of the latest full-resolution screen into 27B Vision + OCR for reading small/blurry text on the next step.','Requires a prior Desktop.Screenshot or action frame; x,y in 0..1 and w,h in 0.04..1.'),
 'desktop.video':card('Desktop.Video(ms, fps)','Record a short real-time video clip (400-4000 ms, 2-6 fps) of the allowed window so 27B can observe motion, cutscenes, or animations.','Use when watching cutscenes, waiting through transitions, or checking whether elements are moving without pressing keys.'),
 'desktop.click_at':card('Desktop.ClickAt(x, y, button)','Click normalized coordinates (0.0-1.0) inside the allowed window without UIAutomation element lookup.','Use when UI elements are absent (e.g. game canvas) or for fast clicks; button is left, right, or double.'),
 'desktop.drag':card('Desktop.Drag(fromX, fromY, toX, toY, button, durationMs)','Drag or sweep from normalized (fromX, fromY) to (toX, toY) over durationMs (40-2000 ms).','Use button="left" or "right" for UI/map dragging; use button="none" for relative 3D camera rotation.'),
 'desktop.hold_key':card('Desktop.HoldKey(key, ms)','Hold a key (e.g. W, A, S, D, SHIFT) down for ms (50-10000 ms) and release.','Use for sustained game movement instead of repeating single taps.'),
 'desktop.sustain':card('Desktop.Sustain(keys, mode, ms)','Start or update non-blocking sustained input (mode="hold" keeps keys down; mode="repeat" taps periodically) for ms (500-30000 ms) while thinking or observing.','Returns in ~200 ms so you can run Desktop.Drag(button="none"), Desktop.Screenshot/Zoom, or Desktop.Key while active; call again to switch keys or extend TTL, or Desktop.Release() to stop.'),
 'desktop.release':card('Desktop.Release()','Stop any active Desktop.Sustain input immediately and release held keys, returning a fresh screenshot when available.','Also auto-releases on task finish, user question, focus loss, or TTL expiry.'),
 'desktop.sequence':card('Desktop.Sequence(actions)','Execute up to 8 allowed PC actions (key, hold_key, click_at, drag, wait) in one fast batch.','hold_key needs key + ms; use standalone Desktop.Scroll(amount) for scrolling. Keys include M, SPACE, ESC, ENTER, TAB, W/A/S/D, 0-9, F1-F12, and UP/DOWN/LEFT/RIGHT.')
});
// Procedures that combine tools. A recipe is shown only when all its tools are offered.
export const toolRecipes=Object.freeze([
 {tools:['local.read','local.replace_lines'],text:'Change a PC file: Read it once, then immediately Replace (without "7 | " line prefixes) or ReplaceLines with that revision; NEVER read the same file twice in a row.'},
  {tools:['workspace.read','workspace.write'],text:'Change a server file: Read it once, then use WorkspaceFile.Replace for partial edits, WorkspaceFile.Append to add to the end, or WorkspaceFile.Write for the complete new content. Never read the same file twice in a row.'},
 {tools:['workspace.replace','workspace.append'],text:'Partial edit or append on the server: prefer WorkspaceFile.Replace(path, oldText, newText) or WorkspaceFile.Append(path, text) over rewriting the whole file with Write.'},
 {tools:['local.run'],text:'Build and run on the PC (path is ALWAYS ".", put script/exe name in command): g++ main.cpp -o app.exe; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; .\\app.exe; exit $LASTEXITCODE'},
 {tools:['workspace.run'],text:'Build and run on the server: g++ -o app main.cpp && ./app (bash allows &&).'},
 // v64-1 review: the server build is offered as the way to the PC only where a Fetch can carry the exe there
 {tools:['workspace.run','local.run'],unless:'local.fetch',text:'Build and test Windows-only code (windows.h, conio.h) on the PC (LocalShell.Run); never stub its headers. On the server it can only be compiled (x86_64-w64-mingw32-g++ -static), not run.'},
 {tools:['workspace.run','local.fetch'],text:'Windows-only code: build the .exe on the server with x86_64-w64-mingw32-g++ -static -o app.exe main.cpp, copy it with LocalFile.FetchFromServer and test it on the PC. The result of the build shows its DLL imports (pe): libstdc++-6.dll, libgcc_s_seh-1.dll or libwinpthread-1.dll there means -static was missing.'},
 // v64-1: one call moves a file across, checked by SHA-256 (11-01: snake.exe was retyped and copied by hand for 17.9 minutes and never arrived)
 {tools:['local.fetch'],text:'Move a server file to the PC (a built .exe, data): one LocalFile.FetchFromServer call; it arrives only when its SHA-256 matches. Never retype a file or try scp.'},
 {tools:['workspace.fetch'],text:'Bring a PC file to the server: one WorkspaceFile.FetchFromPC call; it arrives only when its SHA-256 matches.'},
 // v63.4 §3.6 (review design-4): a worker with the 27B's cases gets the CheckCases recipe instead (it never says to fix a 27B case)
 {tools:['workspace.check'],text:'Verify or review with the 27B cases: run WorkspaceShell.CheckCases first, and again after every change to the program. You cannot change these cases. A failed 27B case is fixed in the program, or reported with achieved=false (quote expected and actual), or returned with Task.DisputeCase when it contradicts the request. Add your own WorkspaceShell.Expect only for what the 27B cases do not check.'},
 {tools:['workspace.expect'],unless:'workspace.check',text:'Verify or review on the server: list the rules the request fixes (normal example, each boundary, each error rule) and check them all in one WorkspaceShell.Expect call; expected values come from the request. For a failed case, first compare its input and expected value with the request. If the request\'s values or rules give that value, it is a defect to fix or to report with achieved=false (quote expected and actual); if not, fix the case to the request (not to the output) and leave the program.'},
 {tools:['local.expect'],text:'Verify or review on the PC: the same with one LocalShell.Expect call.'}
]);
// A short fix for each error code a tool can return; added to the result as `fix`.
export const errorFixes=Object.freeze({
 FILE_EXISTS:'The file exists. Do not create it again. LocalFile.Read it, then edit with that revision; to rewrite it all use LocalFile.ReplaceLines(startLine=1, deleteCount=totalLines).',
 STALE_REVISION:'The file changed or was not read. LocalFile.Read the range again and retry with the new revision and line numbers.',
 FILE_CHANGED:'The file changed after your read. LocalFile.Read it again and retry with the new revision.',
 READ_REQUIRED:'LocalFile.Read the file first, then edit with the returned revision.',
 TEXT_NOT_FOUND:'oldText is not in the file. Copy it exactly from the latest read (no line numbers, same spaces), or use LocalFile.ReplaceLines with line numbers.',
 AMBIGUOUS_MATCH:'oldText occurs more than once. Include neighbouring lines to make it unique, or use LocalFile.ReplaceLines.',
 LINE_RANGE:'Lines start at 1 and deleteCount is a count. Check totalLines of the latest read.',
 FILE_TOO_LARGE:'Files are limited to 64 KiB. Split the code into several files.',
 BINARY_FILE:'Binary files cannot be edited as text.',
 EMPTY_ANCHOR:'To add text without replacing, use LocalFile.Insert.',
 WRITE_SHRINKS_FILE:'This would replace the file with much shorter text. WorkspaceFile.Write replaces the whole file: to append, send the old content plus the new part. If you really want the short file, send the same call again.',
 PLAN_REJECTED:'Not delegated. Keep the valid parts, fix only the listed points and send Worker.Delegate again.',
 PLAN_STALLED:'The plan was rejected too often. Ask the user with User.Ask, or finish with achieved=false and say what is missing.',
 RESUME_STALLED:'The same failure came back several times. Do not resume again with the same evidence: redesign with Worker.Delegate, ask the user with User.Ask, or finish with achieved=false.',
 ENCODING_REQUIRED:'Not run: this would write a file in UTF-16 or ANSI. Use Set-Content/Add-Content/Out-File with -Encoding utf8 instead of > or >> or the default encoding.',
 OUTPUT_LIMIT:'Output above 1 MiB stopped the command. Pipe it through head/tail (Select-Object -First on the PC). Huge compiler output usually means a UTF-16 source file: rewrite it as UTF-8.',
 BUILD_FAILED:'The build of the 27B cases failed: read the compiler error, fix the program, then run WorkspaceShell.CheckCases again.',
 EXPECT_INVALID:'Fix the Expect call: 1-8 cases, each with command and why; expectedExitCode is an integer; match is trimEnd, exact or contains.',
 EXPECT_TOOL_MISSING:'A case of yours runs a command that was not found (missingCommand.instead says what to use). It is not a mismatch of the program: write that case with the command named there, or ./name for the program you built.',
 EXPECT_NOT_RUN:'A case could not be started (wrong path or command). This is not a mismatch: fix path (the working folder, ".") or the command and check again.',
 // v64-1 Fetch (src/fetch.mjs) and the mingw rule (src/image-commands.mjs)
 FETCH_SOURCE_MISSING:'The source file is not there. List the folder (WorkspaceFile.List / LocalFile.List) and use the exact name.',
 FETCH_NOT_A_FILE:'Only a regular file can be copied, onto a file name: the source must be a file (not a folder or link) and to must name a file, not an existing folder. Copy files one by one.',
 FETCH_PC_REFUSED:'The PC helper refused this copy (its reason is in error). Retrying unchanged will fail again: change the path or name, or report it.',
 FETCH_TOO_LARGE:'The file is over 8 MiB. Make it smaller (strip it: x86_64-w64-mingw32-strip, or compress it) or report that it cannot be copied.',
 FETCH_EXISTS:'The destination exists. Choose another name in to, or set overwrite=true only if replacing it is part of the task.',
 FETCH_BAD_PATH:'Use a relative path inside the workspace with an ordinary file name (no .., no reserved Windows name such as CON, no <>"|?*, no trailing dot or space).',
 FETCH_HASH_MISMATCH:'The copy did not arrive intact and nothing was kept. Send it again once; if it fails again, report it.',
 FETCH_SOURCE_CHANGED:'The source changed while it was copied. Wait until it is written completely, then copy it again.',
 FETCH_PC_UNAVAILABLE:'The PC did not answer the copy. Check that the PC is connected (localEnvironment) and try once more; otherwise report it.',
 MINGW_STATIC_REQUIRED:'Add -static to the x86_64-w64-mingw32-g++ link (fixedCommand is the corrected command) and run it again.',
 TIME_LIMIT:'The command hit its time limit. Look for an endless loop or a program waiting for input, or run less at once.',
 // v65 (COLLAB 11-03 06:45, v65-analysis/proposal.md §1 v65): codes that reached the models without a fix, in Japanese, under 120 characters each.
 // The English fixes above stay as they were. Codes whose own error text already says what to do (DISPUTE_*, ESCAPE_RUNAWAY, PS51_CHAIN_OPERATOR,
 // TEST_FILE_PROTECTED, RUN_PATH_INVALID, MODEL_OUTPUT_*) get only the one-step `next` (errorNext); TARGET_SIDE_REFUSED says it all.
 // v65.3 (v66-stack-2, COLLAB 11-03 22:3x): FINISH_REJECTED is left exactly as before: no code, no fix, no next (so no lastFailure.code either).
 // v65 (next) made the 8B write prose to the token limit without a tool call after a rejected finish more often (v65-replay B 11 / A 4), and
 // so did v65.2 with the code alone (v65-2-replay B 4 / A 1; in 8 of the 10 scenes prone to it the code was the only difference from A).
 PATH_INVALID:'path は作業場からの相対で、英数字と _ . / - だけ。空白・日本語・\\・先頭や末尾の /・./・.. は使えない。例: src/main.cpp',
 SYMLINK_REFUSED:'シンボリックリンクは使えない。WorkspaceShell.Run で rm してから、実ファイルを WorkspaceFile.Write で作る。',
 READ_NOT_TEXT:'Read はファイル（64 KiB まで）だけ。フォルダーは WorkspaceFile.List、大きいファイルは WorkspaceShell.Run で head -n 100 や grep -n を使う。',
 WRITE_TOO_LARGE:'Write は 64 KiB（バイト数）まで。日本語は 1 字 3 バイト。ファイルを分けて 1 つずつ書く。',
 WRITE_NO_NAME:'path にファイル名まで書く（"." はフォルダー）。例: src/main.cpp',
 COMMAND_LENGTH:'command は 1〜4000 字。長いソースは WorkspaceFile.Write で保存し、Run は g++ main.cpp のように短くする。',
 NOT_FOUND:'そのファイルかフォルダーは無い。WorkspaceFile.List で名前と場所を確かめる。',
 IS_FOLDER:'path はフォルダー。ファイル名まで書くか、中身を WorkspaceFile.List で見る。',
 NOT_FOLDER:'path の途中にファイルがある（フォルダーではない）。WorkspaceFile.List で形を確かめる。',
 NO_PROGRESS:'結果は前回と同じ（変更なし）。読み直さず、直す（Write・Replace）か、確かめる（Run）か、Task.Finish で報告する。',
 DUPLICATE_OP:'同じ操作は流し直さず、前回の結果を返した。ファイルを直してから、別の確かめを流す。',
 ADVISOR_UNAVAILABLE:'27B の助言を受け取れなかった。質問を 1〜2 文に縮めて 1 回だけやり直し、だめなら Task.Finish（achieved=false）で報告する。',
 PC_ERROR:'PC のヘルパーが断った（理由は error）。理由を読み、path か引数を変えてから送り直す。',
 PC_BUSY:'PC は別の操作の途中。その結果を待ち、1 回に 1 操作ずつ呼ぶ。',
 PC_TIMEOUT:'PC が時間内に答えなかった。PC の接続（localEnvironment）を確かめ、1 回だけやり直す。',
 TIMEOUT_RANGE:'timeoutSeconds は 1〜3600 の整数（省くと 120 秒）。',
 USER_QUESTION_INVALID:'text は 1〜4000 字、options は 5 件まで。長い報告は Task.Finish の answer に書く。',
 SEARCH_FAILED:'検索に失敗した。語を短くして 1 回だけやり直し、だめなら検索なしで進めて、根拠が無いと報告する。',
 OCR_UNSUPPORTED_FILE:'OCR は画像（png/jpg/webp/bmp/tiff/gif）と PDF だけに対応しています。対象ファイルの拡張子を確かめてください。',
 OCR_INVALID_PAGES:'pages は ""（省略相当）か "1"・"1-3"・"1,3,5"（最大 10 ページ）で指定してください。',
 OCR_UNAVAILABLE:'サーバーの OCR 実行環境が使えません。利用可否または設定を確認して報告してください。',
 OCR_FAILED:'OCR での文字抽出に失敗しました。ファイル破損やページ範囲を確かめ、別手段または失敗報告へ切り替えてください。',
 VIEW_IMAGE_UNSUPPORTED:'画像ファイル（png/jpg/webp/bmp/gif）だけ読み込めます。拡張子を確認してください。',
 VIEW_IMAGE_TOO_LARGE:'画像が大きすぎます（上限 2 MiB）。縮小するか WorkspaceFile.Ocr を使ってください。',
 VIEW_IMAGE_WORKER:'8B モデルでは画像を見られません。WorkspaceFile.Ocr で文字を読むか、Planner.Ask で 27B に確認を依頼してください。'
});
// v65: the one step to take next, beside fix (error results only; about 10-25 tokens)
export const errorNext=Object.freeze({
 TEXT_NOT_FOUND:'LocalFile.Read をやり直し、oldText をその本文から写す',STALE_REVISION:'LocalFile.Read をやり直し、新しい revision で編集する',
 FILE_CHANGED:'LocalFile.Read をやり直してから編集する',READ_REQUIRED:'LocalFile.Read してから編集する',FILE_EXISTS:'LocalFile.Read して、その revision で編集する',
 AMBIGUOUS_MATCH:'前後の行を足して oldText を一意にする',OUTPUT_LIMIT:'出力を head か Select-Object -First で絞って流し直す',TIME_LIMIT:'ループか入力待ちを直してから流し直す',
 PATH_INVALID:'path を src/main.cpp の形にして呼び直す',SYMLINK_REFUSED:'rm でリンクを消し、実ファイルを Write する',READ_NOT_TEXT:'WorkspaceFile.List か head -n 100 で見る',
 WRITE_TOO_LARGE:'ファイルを分けて 1 つずつ Write する',WRITE_NO_NAME:'path をファイル名まで書いて Write し直す',COMMAND_LENGTH:'ソースを Write で保存し、短いコマンドで Run する',
 NOT_FOUND:'WorkspaceFile.List で名前を確かめる',IS_FOLDER:'WorkspaceFile.List で中身を見る',NOT_FOLDER:'WorkspaceFile.List で形を確かめる',
 NO_PROGRESS:'Write・Run・Task.Finish のどれか 1 つをする',DUPLICATE_OP:'直してから別の確かめを流す',ADVISOR_UNAVAILABLE:'縮めて 1 回だけ Planner.Ask する',
 PC_ERROR:'error の理由に合わせて path か引数を変える',PC_BUSY:'前の操作の結果を待つ',PC_TIMEOUT:'接続を確かめて 1 回だけ送る',TIMEOUT_RANGE:'timeoutSeconds を 1〜3600 にする',
 USER_QUESTION_INVALID:'縮めて User.Ask し直す',SEARCH_FAILED:'語を短くして 1 回だけ Web.Search する',
 DISPUTE_UNKNOWN_CASE:'一覧にある case id で返す',DISPUTE_REQUEST_TEST:'プログラムを直す',DISPUTE_NOT_FAILED:'WorkspaceShell.CheckCases を流してから返す',
 DISPUTE_STALE:'WorkspaceShell.CheckCases を流し直す',DISPUTE_INVALID:'kind を決まった 3 つから選ぶ',DISPUTE_QUOTE:'依頼の文をそのまま quote に写す',
 DISPUTE_NOT_PRESENTATION:'プログラムを直す',DISPUTE_KEPT:'プログラムを直す',DISPUTE_LIMIT:'プログラムを直すか、achieved=false で報告する',
 TEST_FILE_PROTECTED:'試験ファイルは変えず、プログラムを直す',ESCAPE_RUNAWAY:'エスケープを重ねずに書き直す',PS51_CHAIN_OPERATOR:'「A; if ($?) { B }」の形に書き直す',
 RUN_PATH_INVALID:'path="." にし、ファイル名は command に書く',
 MODEL_OUTPUT_TRUNCATED:'1 回の出力を短くし、1 ファイルずつ書く',MODEL_OUTPUT_REPEATING:'同じ文を繰り返さず、1 操作だけ書く',
 OCR_UNSUPPORTED_FILE:'画像か PDF のパスでやり直す',OCR_INVALID_PAGES:'pages を "" か "1-3" でやり直す',
 OCR_UNAVAILABLE:'OCR 不可として別の方法で進める',OCR_FAILED:'範囲やファイルを確認してやり直す',
 VIEW_IMAGE_UNSUPPORTED:'画像パスを指定し直す',VIEW_IMAGE_TOO_LARGE:'WorkspaceFile.Ocr を使う',VIEW_IMAGE_WORKER:'WorkspaceFile.Ocr を使う'
});
// The PC helper reports the output limit in Japanese (97bdb4d5: 6 stops on a UTF-16 header).
// v65: the messages that came without a code (the texts are unchanged: task-checks.mjs and tests match them); the first match names the code
const messageCodes=[[/Command output limit exceeded|コマンド出力が1MiBを超え/,'OUTPUT_LIMIT'],[/Command time limit exceeded|コマンドが設定時間を超え/,'TIME_LIMIT'],
 [/^(?:Use a relative workspace path without traversal|Path escapes workspace)$/,'PATH_INVALID'],[/^Workspace symlinks are not supported$/,'SYMLINK_REFUSED'],
 [/^Read a regular text file up to 64 KiB$/,'READ_NOT_TEXT'],[/^Write content must fit 64 KiB$/,'WRITE_TOO_LARGE'],[/^Specify a filename$/,'WRITE_NO_NAME'],
 [/^Command must contain 1–4000 characters$/,'COMMAND_LENGTH'],[/^ENOENT: /,'NOT_FOUND'],[/^EISDIR: /,'IS_FOLDER'],[/^(?:ENOTDIR|EEXIST): /,'NOT_FOLDER'],
 [/^PC action is already pending$/,'PC_BUSY'],[/^PC操作がタイムアウトしました$/,'PC_TIMEOUT'],[/^timeoutSeconds must be between 1 and 3600$/,'TIMEOUT_RANGE'],
 [/^Invalid user question$/,'USER_QUESTION_INVALID'],[/^(?:Search query must contain|DuckDuckGo|Search response is too large)/,'SEARCH_FAILED'],
 [/^LocalShell\.(?:Run|Expect) の path はファイル名ではなく/,'RUN_PATH_INVALID'],[/^PC: /,'PC_ERROR']];
export const messageCode=error=>typeof error==='string'&&error?messageCodes.find(([pattern])=>pattern.test(error))?.[1]:undefined;
// v65: code (when only the message names it), fix and next, as flat keys beside error (error stays a string: the guard, the advisor facts and
// the tests read it as one). An existing fix or next is kept. Only results with a code, or with an error a message code matches, change.
export function withFix(output){
 if(!output||typeof output!=='object'||Array.isArray(output))return output;
 const own=output.code??output.errorCode,code=own??messageCode(output.error);
 if(!code)return output;
 // the guard's own codes belong to its error text: a stall or a repeat that the harness cleared (error removed) gets no fix
 if(['NO_PROGRESS','DUPLICATE_OP'].includes(own)&&!(typeof output.error==='string'&&output.error))return output;
 const fix=output.fix??errorFixes[code],next=output.next??errorNext[code];
 if(own&&fix===output.fix&&next===output.next)return output;
 return {...output,...(own?{}:{code}),...(fix!==undefined?{fix}:{}),...(next!==undefined?{next}:{})};
}
// v65: a thrown tool error as the model's result: the reason of an aborted command (spawn keeps 'Command time/output limit exceeded' in
// e.cause, the message is only 'The operation was aborted'), the workspace root cut out of the text, and the code the error itself carries
// (a Planner.Ask whose advisor call failed: ADVISOR_UNAVAILABLE). Node's errno codes are left to messageCodes (ENOENT -> NOT_FOUND ...).
// review wf_3c648b22-291: a real spawn abort has code ABORT_ERR (Node's), which must not hide the reason's code; only harness codes are
// carried (not Node's E*/ERR_*/ABORT_ERR, not MODEL_* of a tool's own model call); the root is cut at path boundaries only.
const ADVISOR_FAILED=/^(?:Context budget exceeded|Model output incomplete|Model HTTP |Model API HTTP |Model returned no text|Model did not return|Context preflight|The operation was aborted due to timeout|27Bの助言・質問形式が不正です)/;
const carriedCode=code=>typeof code==='string'&&!/^MODEL_/.test(code)&&(code in errorFixes||code in errorNext);
const escapeRe=text=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
export function cutRoot(message,root){const base=String(root??'').replace(/\/+$/,'');if(base.length<2)return message;
 return message.replace(new RegExp('(?<![\\w./-])'+escapeRe(base)+'(?:/|(?![\\w./-]))','g'),match=>match.endsWith('/')?'':'.');}
export function errorResult(e,{root,tool,advisor}={}){
 const source=e?.name==='AbortError'&&e.cause instanceof Error?e.cause:e;
 let message=typeof source==='string'?source:typeof source?.message==='string'?source.message:'';
 if(!message)message=typeof e?.toolResult?.error==='string'&&e.toolResult.error?e.toolResult.error:'不明なエラー（'+(source===null?'null':Array.isArray(source)?'array':typeof source)+'）';
 if(typeof root==='string')message=cutRoot(message,root);
 const own=e?.toolResult?.code,asked=advisor??tool==='planner.ask';
 const code=own??(asked&&ADVISOR_FAILED.test(message)?'ADVISOR_UNAVAILABLE':undefined)??(e?.toolResult?.timedOut===true?'TIME_LIMIT':undefined)??(source===e&&carriedCode(e?.code)?e.code:undefined);
 return {...e?.toolResult,error:message,...(code&&!own?{code}:{})};
}
const card$=tool=>toolCards[tool]??directCards[tool]??pcControlCards[tool]??card(toolNames[tool]??directToolNames[tool]??tool,'');
export const nativeDescription=tool=>{const {use,rules}=card$(tool);return [use,rules].filter(Boolean).join(' ');};
const line=(tool,full=true)=>{const {call,use,rules}=card$(tool);return '- '+call+': '+use+(full&&rules?' '+rules:'');};
const recipesFor=tools=>toolRecipes.filter(recipe=>recipe.tools.every(tool=>tools.includes(tool))&&!(recipe.unless&&tools.includes(recipe.unless))).map(recipe=>'- '+recipe.text);
// JSON-protocol workers read the cards in the system prompt; native workers get them as tool descriptions.
export function workerToolGuide(tools,{native=false}={}){
 const recipes=recipesFor(tools);
 return [native?'':'Tools:\n'+tools.map(tool=>line(tool)).join('\n'),recipes.length?'Recipes:\n'+recipes.join('\n'):''].filter(Boolean).join('\n');
}
// The planner sees its own tools in full and the names of the 8B tools, so its instructions only ask for what a worker can do
// (the server has no partial edit: WorkspaceFile.Write replaces a whole file).
export function plannerToolGuide(own,workerTools){
 const names=workerTools.map(tool=>card$(tool).call.replace(/\(.*$/,''));
 return 'Your tools:\n'+own.map(tool=>line(tool)).join('\n')+(names.length?'\n8B worker tools: '+names.join(', ')+'. On the server a file is written whole (no partial edit); on the PC files are edited by line.':'');
}
// The advisor answers one 8B question: the call shapes and the recipes for the tools that worker has.
export function advisorToolGuide(tools){
 const recipes=recipesFor(tools);
 return tools.map(tool=>line(tool)).join('\n')+(recipes.length?'\n'+recipes.join('\n'):'');
}
