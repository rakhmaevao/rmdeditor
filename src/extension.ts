import * as vscode from 'vscode';
import * as path from 'node:path';
import {randomBytes} from 'node:crypto';
import {deflateRawSync} from 'node:zlib';
import {marked} from 'marked';
// PlantUML text encoding: raw-deflated source, then base64 with the
// diagram-URL alphabet (`-` for 62, `_` for 63).
const plantumlAlphabet='0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_';
function plantumlEncode(text:string){
 const bytes=deflateRawSync(Buffer.from(text,'utf8'));
 let out='',buffer=0,bits=0;
 for(const byte of bytes){buffer=(buffer<<8)|byte;bits+=8;while(bits>=6){bits-=6;out+=plantumlAlphabet[(buffer>>bits)&63];}}
 if(bits>0)out+=plantumlAlphabet[(buffer<<(6-bits))&63];
 return out;
}
export function activate(context: vscode.ExtensionContext) {
 // Diagnostics for editor lag and cursor jumps live in the "RMdEditor" output
 // channel (Developer: Toggle Output / command rmdeditor.showLog).
 const channel=vscode.window.createOutputChannel('RMdEditor');
 const stamp=()=>{const now=new Date();return `${now.toLocaleTimeString('ru-RU',{hour12:false})}.${String(now.getMilliseconds()).padStart(3,'0')}`;};
 const log=(message:string)=>channel.appendLine(`[${stamp()}] ${message}`);
 context.subscriptions.push(channel,vscode.commands.registerCommand('rmdeditor.showLog',()=>channel.show(true)));
 // The palette command targets the custom editor that resolved last and is
 // still open; the webview inserts an empty 2×2 pipe table at the cursor.
 let activeWeb:vscode.Webview|null=null;
 // Webviews by document, so commands target the editor that is actually
 // active — with several documents open, activeWeb alone would not do.
 const webviews=new Map<string,vscode.Webview>();
 // Ctrl+V with focus somewhere in the workbench (not inside the webview)
 // reaches VS Code's keybinding system, which cannot paste into a custom
 // editor. The command reads the clipboard itself and hands the text to the
 // active editor's webview; with focus inside the webview the key never gets
 // here, so the webview's own paste path is not doubled.
 context.subscriptions.push(vscode.commands.registerCommand('rmdeditor.paste',()=>{
  const tab=vscode.window.tabGroups.activeTabGroup.activeTab;
  const input=tab&&tab.input instanceof vscode.TabInputCustom&&tab.input.viewType==='rmdeditor.live'?tab.input:undefined;
  const uri=input?.uri?.toString();
  const target=(uri?webviews.get(uri):undefined)??activeWeb;
  if(!target)return;
  void (async()=>{
   let text='';
   try { text = await vscode.env.clipboard.readText(); } catch { /* nothing to paste */ }
   if(text)target.postMessage({type:'clipboard',requestId:-1,text});
  })();
 }));
 context.subscriptions.push(vscode.commands.registerCommand('rmdeditor.insertTable2x2',()=>{if(activeWeb)void activeWeb.postMessage({type:'insertTable'});}));
 log('расширение активировано');
 context.subscriptions.push(vscode.window.registerCustomEditorProvider('rmdeditor.live', {
  async resolveCustomTextEditor(document, panel) {
   const name=path.basename(document.uri.fsPath);
   log(`${name}: редактор открыт`);
   const web = panel.webview;
   const documentDirectory=vscode.Uri.joinPath(document.uri,'..');
   web.options = {enableScripts:true,localResourceRoots:[vscode.Uri.joinPath(context.extensionUri,'dist'),documentDirectory,...(vscode.workspace.workspaceFolders??[]).map(folder=>folder.uri)]};
   const nonce = randomBytes(18).toString('hex');
   const script = web.asWebviewUri(vscode.Uri.joinPath(context.extensionUri,'dist/editor.js'));
   const fontConfiguration=()=>{const config=vscode.workspace.getConfiguration('editor');return{fontFamily:String(config.get('fontFamily')||''),fontSize:Number(config.get('fontSize')||14)};};
   const attribute=(value:string)=>value.replace(/&/g,'&amp;').replace(/"/g,'&quot;');
   const fontVars=(font:{fontFamily:string,fontSize:number})=>`--rmd-font-size:${font.fontSize}px${font.fontFamily?`;--rmd-font-family:${attribute(font.fontFamily)}`:''}`;
   web.html = `<!doctype html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src ${web.cspSource} https: http: data:; font-src ${web.cspSource};"></head><body style="${fontVars(fontConfiguration())}"><div id="editor"></div><script nonce="${nonce}" src="${script}"></script></body></html>`;
   let applying = false;
   const imageSources=(text:string)=>{
    const sources:Record<string,string>=Object.create(null);
    marked.walkTokens(marked.lexer(text),token=>{
     if(token.type!=='image')return;
     const href=token.href;
     if(/^(https?:|data:image\/)/i.test(href)){sources[href]=href;return;}
     if(/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//'))return;
     try {
      // A bare relative URI defaults to file: in VS Code and gains a leading
      // slash. Use a neutral scheme so relative paths remain relative.
      const relative=vscode.Uri.parse(`markdown-image:${href}`);
      const file=relative.path.startsWith('/')?documentDirectory.with({path:relative.path}):vscode.Uri.joinPath(documentDirectory,relative.path);
      const target=file.with({query:relative.query,fragment:relative.fragment});
      sources[href]=web.asWebviewUri(target).toString();
     }catch{/* Keep malformed paths visible as an unavailable image. */}
    });
    return sources;
   };
   const send = () => {
    const text=document.getText();
    const started=Date.now();
    const sources=imageSources(text);
    log(`${name}: отправка документа v${document.version}, ${text.length} символов (разбор изображений ${Date.now()-started} мс)`);
    return web.postMessage({type:'document',text,version:document.version,imageSources:sources});
   };
   // Opens a text document and, with a fragment, jumps to the matching
   // heading. Both literal heading text and slugified fragments match, since
   // the slug transform is idempotent.
   const openDocument=async(target:vscode.Uri,fragment?:string)=>{
    const opened=await vscode.workspace.openTextDocument(target);
    const editor=await vscode.window.showTextDocument(opened);
    if(fragment===undefined)return;
    const slug=(s:string)=>s.toLowerCase().trim().replace(/[^\p{L}\p{N}_\s-]/gu,'').replace(/\s+/g,'-');
    let wanted:string;
    try{wanted=decodeURIComponent(fragment);}catch{wanted=fragment;}
    const goal=slug(wanted);
    for(let i=0;i<opened.lineCount;i++){
     const heading=/^#{1,6}\s+(.+?)\s*#*\s*$/.exec(opened.lineAt(i).text);
     if(heading && slug(heading[1])===goal){editor.selection=new vscode.Selection(i,0,i,0);editor.revealRange(new vscode.Range(i,0,i,0));break;}
    }
   };
   let queue = Promise.resolve();
   // Every applied edit records the text it wrote and when. A change event
   // landing outside the `applying` window right afterwards is either an echo
   // of our own edit (no-op) or the model being rolled back (autosave racing
   // the apply); rolling back must be restored or the webview edit gets lost.
   let lastApply = 0;
   let lastAppliedText = document.getText();
   const applyText = async(text:string)=>{
    const edit = new vscode.WorkspaceEdit();
    edit.replace(document.uri,new vscode.Range(0,0,document.lineCount,0),text);
    applying = true;
    try {
     const started=Date.now();
     await vscode.workspace.applyEdit(edit);
     lastApply=Date.now();
     lastAppliedText=text;
     log(`${name}: документ заменён целиком за ${Date.now()-started} мс, теперь v${document.version}`);
    } finally { applying = false; }
   };
   // Rendered PlantUML pictures are cached per editor by source code; a
   // failed fetch is not cached, so a retry happens on the next request.
   const plantumlCache=new Map<string,string>();
   const messages = web.onDidReceiveMessage(message => {
    if(message.type === 'log' && typeof message.text === 'string') { channel.appendLine(`[${stamp()}] [webview] ${message.text}`); return; }
    // The webview's own paste event could not read the system clipboard
    // (dictation tools under Wayland): the host reads it instead.
    if(message.type === 'readClipboard' && typeof message.requestId === 'number') {
     const requestId = message.requestId;
     void (async()=>{
      let text = '';
      try { text = await vscode.env.clipboard.readText(); } catch { /* keep the empty answer */ }
      web.postMessage({type:'clipboard', requestId, text});
     })();
     return;
    }
    if(message.type === 'renderPlantuml' && typeof message.code === 'string') {
     const code=message.code;
     const cached=plantumlCache.get(code);
     if(cached!==undefined){void web.postMessage({type:'plantuml',code,uri:cached});return;}
     const started=Date.now();
     void (async()=>{
      const server=String(vscode.workspace.getConfiguration('rmdeditor').get('plantumlServer')||'https://www.plantuml.com/plantuml').replace(/\/+$/,'');
      const response=await fetch(`${server}/svg/${plantumlEncode(code)}`);
      if(!response.ok)throw new Error(`сервер вернул ${response.status}`);
      const body=Buffer.from(await response.arrayBuffer());
      if(!body.length)throw new Error('сервер вернул пустой ответ');
      const uri=`data:image/svg+xml;base64,${body.toString('base64')}`;
      plantumlCache.set(code,uri);
      while(plantumlCache.size>40)plantumlCache.delete(plantumlCache.keys().next().value!);
      log(`${name}: plantuml отрисована сервером за ${Date.now()-started} мс`);
      await web.postMessage({type:'plantuml',code,uri});
     })().catch(error=>{
      log(`${name}: plantuml не удалось за ${Date.now()-started} мс: ${error}`);
      void web.postMessage({type:'plantuml',code,uri:''});
     });
     return;
    }
    if(message.type === 'ready') { log(`${name}: webview готов — отправляю документ`); void send(); return; }
    if(message.type === 'openLink' && typeof message.href === 'string') {
     const href=message.href;
     void (async()=>{
      if(/^(https?:|mailto:)/i.test(href)){await vscode.env.openExternal(vscode.Uri.parse(href));return;}
      if(/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//'))return;
      const [file,fragment]=href.split('#');
      await openDocument(file?vscode.Uri.file(path.resolve(path.dirname(document.uri.fsPath),decodeURIComponent(file))):document.uri,fragment);
     })().catch(error=>void vscode.window.showErrorMessage(`Не удалось открыть ссылку: ${error}`));
     return;
    }
    if(message.type === 'openWiki' && typeof message.target === 'string') {
     const target=message.target;
     void (async()=>{
      const [name,...rest]=target.split('#');
      const note=name.trim(),fragment=rest.join('#');
      if(!note){if(fragment)await openDocument(document.uri,fragment);return;}
      const directory=path.dirname(document.uri.fsPath);
      const direct=(candidate:string)=>vscode.Uri.file(path.resolve(directory,candidate));
      const hasExtension=/\.[a-z][a-z0-9]*$/i.test(note);
      const candidates=hasExtension?[note]:[`${note}.md`,note];
      for(const candidate of candidates){
       const file=direct(candidate);
       try{
        const stat=await vscode.workspace.fs.stat(file);
        if(stat.type&vscode.FileType.File){await openDocument(file,fragment);return;}
       }catch{/* Missing candidate — keep looking. */}
      }
      // Nothing next to the document: match the note name anywhere in the
      // workspace, first by relative path, then by bare file name.
      if(vscode.workspace.workspaceFolders?.length){
       const wanted=note.toLowerCase().replaceAll('\\','/');
       const bySuffix=(list:readonly vscode.Uri[])=>list.find(file=>{
        const p=file.path.toLowerCase();
        return p.endsWith(`/${wanted}`)||p.endsWith(`/${wanted}.md`);
       });
       const markdown=await vscode.workspace.findFiles('**/*.md');
       const hit=bySuffix(markdown)??(hasExtension?undefined:bySuffix(await vscode.workspace.findFiles('**/*')));
       if(hit){await openDocument(hit,fragment);return;}
      }
      // Nothing anywhere: create the note next to the document right away.
      const file=direct(hasExtension?note:`${note}.md`);
      await vscode.workspace.fs.writeFile(file,new Uint8Array());
      await openDocument(file,fragment);
     })().catch(error=>void vscode.window.showErrorMessage(`Не удалось открыть ссылку: ${error}`));
     return;
    }
    if(message.type !== 'edit' || typeof message.text !== 'string') return;
    log(`${name}: правка от webview: версия правки ${message.version}, документ v${document.version}, ${message.text.length} символов`);
    queue = queue.then(async () => {
     if(message.version !== document.version) {
      log(`${name}: РАСХОЖДЕНИЕ ВЕРСИЙ (правка v${message.version}, документ v${document.version}) — документ уйдёт в webview целиком, курсор в нём собьётся`);
      await send(); return;
     }
     await applyText(message.text);
     const started=Date.now();
     const sources=imageSources(document.getText());
     const ms=Date.now()-started;
     if(ms>50)log(`${name}: разбор изображений для ack затянулся: ${ms} мс`);
     await web.postMessage({type:'ack',version:document.version,imageSources:sources});
    }).catch(error => { log(`${name}: ошибка применения правки: ${error}`); void vscode.window.showErrorMessage(String(error)); void send(); });
   });
   const changes = vscode.workspace.onDidChangeTextDocument(e => {
    if(e.document.uri.toString()!==document.uri.toString())return;
    // Saving fires change events with no content changes; answering them with
    // send() rebuilds the webview mid-typing and resets its cursor.
    if(e.contentChanges.length===0)return;
    if(applying)return;
    if(Date.now()-lastApply<250){
     if(document.getText()===lastAppliedText)log(`${name}: эхо собственной правки v${document.version}, текст совпадает — игнорирую`);
     else{
      log(`${name}: документ откатился сразу после собственной правки — восстанавливаю применённый текст`);
      queue=queue.then(async()=>{await applyText(lastAppliedText);void send();}).catch(error=>{log(`${name}: не удалось восстановить документ: ${error}`);void send();});
     }
     return;
    }
    log(`${name}: внешнее изменение v${document.version} (причина: ${e.reason===vscode.TextDocumentChangeReason.Undo?'отмена':e.reason===vscode.TextDocumentChangeReason.Redo?'повтор':'правка'}), отправляю документ`);
    void send();
   });
   const fonts = vscode.workspace.onDidChangeConfiguration(e=>{
    if(!e.affectsConfiguration('editor.fontFamily') && !e.affectsConfiguration('editor.fontSize'))return;
    void web.postMessage({type:'font',...fontConfiguration()});
   });
   activeWeb=web;
   webviews.set(document.uri.toString(),web);
   panel.onDidDispose(() => {log(`${name}: редактор закрыт`);if(activeWeb===web)activeWeb=null;webviews.delete(document.uri.toString());messages.dispose();changes.dispose();fonts.dispose();});
  }
 },{supportsMultipleEditorsPerDocument:false}));
}
