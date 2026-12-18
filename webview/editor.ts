import {EditorState, EditorSelection, StateEffect, StateField, Text, SelectionRange, countColumn, findColumn} from '@codemirror/state';
import {EditorView, Decoration, DecorationSet, ViewUpdate, WidgetType, keymap, lineNumbers, drawSelection} from '@codemirror/view';
import {markdown} from '@codemirror/lang-markdown';
import {syntaxTree} from '@codemirror/language';
import type{SyntaxNode} from '@lezer/common';
import {defaultKeymap, history, historyKeymap, addCursorAbove, addCursorBelow} from '@codemirror/commands';
import {SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery, highlightSelectionMatches, openSearchPanel, replaceAll, replaceNext, search, searchKeymap, selectMatches, setSearchQuery} from '@codemirror/search';
import mermaid from 'mermaid';
import {GFM} from '@lezer/markdown';
import {marked, Tokens} from 'marked';
import hljs from 'highlight.js';
declare function acquireVsCodeApi(): {postMessage(value:unknown):void};
const api=acquireVsCodeApi();
// Diagnostics relayed to the host's RMdEditor output channel; timestamps are
// milliseconds since webview boot.
const booted=performance.now();
const log=(message:string)=>api.postMessage({type:'log',text:`+${Math.round(performance.now()-booted)} мс ${message}`});
log('webview запущен');
mermaid.initialize({startOnLoad:false,suppressErrorRendering:true,securityLevel:'strict',theme:'base',themeVariables:{background:'#ffffff',primaryColor:'#eceff4',primaryTextColor:'#434c5e',primaryBorderColor:'#88c0d0',lineColor:'#81a1c1',secondaryColor:'#e5e9f0',tertiaryColor:'#d8dee9',fontFamily:'sans-serif'}});
let serial=0;
// Finished SVGs are kept by source code: the widget then appears in one
// layout step, and a placeholder of a different height never kicks the sheet
// when the cursor leaves the block.
const diagramCache=new Map<string,string>();
function rememberDiagram(code:string,svg:string){
 diagramCache.set(code,svg);
 while(diagramCache.size>40)diagramCache.delete(diagramCache.keys().next().value!);
}
function mermaidSource(raw:string){
 const match=raw.match(/^(`{3,}|~{3,})mermaid[^\n]*\n([\s\S]*?)\n\1\s*$/);
 return match?match[2]:null;
}
function plantumlSource(raw:string){
 const match=raw.match(/^(`{3,}|~{3,})(?:plantuml|puml)[^\n]*\n([\s\S]*?)\n\1\s*$/);
 return match?match[2]:null;
}
class Diagram extends WidgetType {
 constructor(readonly code:string,readonly pos:number){super();}
 eq(other:Diagram){return other.code===this.code && other.pos===this.pos;}
 toDOM(view:EditorView){
  const el=document.createElement('div');el.className='diagram';el.title='Нажмите, чтобы редактировать Mermaid';
  // Alt belongs to multi-cursor clicks: keep the widget out of the way.
  el.onclick=e=>{if(e.altKey)return;view.dispatch({selection:{anchor:this.pos}});view.focus();};
  const cached=diagramCache.get(this.code);
  if(cached){el.innerHTML=cached;view.requestMeasure();return el;}
  el.textContent='Рисуем Mermaid…';
  const started=performance.now();
  void mermaid.render(`diagram-${serial++}`,this.code).then(({svg})=>{rememberDiagram(this.code,svg);el.innerHTML=svg;view.requestMeasure();log(`mermaid отрисована за ${Math.round(performance.now()-started)} мс`);}).catch(()=>{el.textContent='Ошибка Mermaid — нажмите, чтобы исправить код';view.requestMeasure();log(`mermaid упала через ${Math.round(performance.now()-started)} мс`);});
  return el;
 }
 ignoreEvent(){return true;}
}
// PlantUML renders on the extension host (a configured PlantUML server): the
// widget asks for a picture, the host answers with a data URI. Results are
// remembered by source code — including failures — so a re-created widget
// never re-requests the same code.
const plantumlResults=new Map<string,string>();
const plantumlWaiters=new Map<string,((uri:string)=>void)[]>();
const plantumlPending=new Set<string>();
function requestPlantuml(code:string,deliver:(uri:string)=>void){
 const result=plantumlResults.get(code);
 if(result!==undefined){deliver(result);return;}
 plantumlWaiters.set(code,(plantumlWaiters.get(code)??[]).concat([deliver]));
 if(plantumlPending.has(code))return;
 plantumlPending.add(code);
 api.postMessage({type:'renderPlantuml',code});
}
class PlantUml extends WidgetType {
 constructor(readonly code:string,readonly pos:number){super();}
 eq(other:PlantUml){return other.code===this.code && other.pos===this.pos;}
 toDOM(view:EditorView){
  const el=document.createElement('div');el.className='diagram';el.title='Нажмите, чтобы редактировать PlantUML';
  el.onclick=e=>{if(e.altKey)return;view.dispatch({selection:{anchor:this.pos}});view.focus();};
  const apply=(uri:string)=>{
   plantumlResults.set(this.code,uri);plantumlPending.delete(this.code);
   if(uri){
    const html=`<img src="${uri.replace(/"/g,'&quot;')}" alt="Диаграмма PlantUML">`;
    rememberDiagram(this.code,html);el.innerHTML=html;
   }else el.textContent='Ошибка PlantUML — нажмите, чтобы исправить код';
   view.requestMeasure();
  };
  const cached=diagramCache.get(this.code);
  if(cached){el.innerHTML=cached;view.requestMeasure();return el;}
  el.textContent='Рисуем PlantUML…';
  const started=performance.now();
  requestPlantuml(this.code,uri=>{log(`plantuml ${uri?'отрисована':'упала'} через ${Math.round(performance.now()-started)} мс`);apply(uri);});
  return el;
 }
 ignoreEvent(){return true;}
}
// While the cursor sits inside a mermaid block, its diagram is rendered in
// advance: leaving the block then finds the picture ready and replaces the
// source without an intermediate placeholder shifting the content twice.
let prewarmTimer:number|undefined;
function prewarmDiagram(view:EditorView){
 const pos=view.state.selection.main.head;
 for(let node:SyntaxNode|null=syntaxTree(view.state).resolveInner(pos,-1);node;node=node.parent){
  if(node.name!=='FencedCode')continue;
  const raw=view.state.doc.sliceString(node.from,node.to);
  const code=mermaidSource(raw);
  if(code!==null&&!diagramCache.has(code)){
   const started=performance.now();
   void mermaid.render(`diagram-${serial++}`,code).then(({svg})=>{rememberDiagram(code,svg);log(`диаграмма приготовлена заранее за ${Math.round(performance.now()-started)} мс`);}).catch(()=>{});
   break;
  }
  const plantuml=plantumlSource(raw);
  if(plantuml!==null&&!plantumlResults.has(plantuml))requestPlantuml(plantuml,()=>{});
  break;
 }
}
// GFM tables render as a live spreadsheet-like widget: each cell is edited in
// place (plain text while typing, rendered markdown at rest), keys walk the
// grid, and the toolbar restructures rows and columns. The document keeps only
// valid pipe-table markdown — every change is serialized back into it.
interface TableGrid{align:(string|null)[],header:string[],rows:string[][]}
// Parsed by hand, not via marked: its GFM tokenizer absorbs the plain-text
// line that directly follows a table into `rows`, which would rewrite the
// document on the first edit. Only pipe-carrying lines count as rows.
function parseTable(raw:string):TableGrid{
 const lines=raw.split('\n');
 const split=(line:string)=>line.replace(/^\s*\|/,'').replace(/\|\s*$/,'').split('|').map(cell=>cell.trim().replace(/\\\|/g,'|'));
 if(lines.length<2||!/^\s*\|?[\s:|-]+\|?[\s:|-]*$/.test(lines[1])||!/\|/.test(lines[1]))return{align:[],header:[],rows:[]};
 const align=split(lines[1]).map(cell=>cell.startsWith(':')&&cell.endsWith(':')?'center':cell.endsWith(':')?'right':null);
 return{align,header:split(lines[0]),rows:lines.slice(2).filter(line=>line.includes('|')).map(split)};
}
// GFM cells are single-line: pipes are escaped and hard newlines become spaces.
function escapeCell(text:string){return text.replace(/\|/g,'\\|').replace(/\r?\n/g,' ');}
function serializeTable(grid:TableGrid){
 const line=(cells:string[])=>`| ${cells.map(escapeCell).join(' | ')} |`;
 const separator=`| ${grid.align.map(a=>a==='center'?'---:':a==='right'?'---:':'---').join(' | ')} |`;
 return [line(grid.header),separator,...grid.rows.map(line)].join('\n');
}
class TableBlock extends WidgetType {
 raw:string;
 private grid:TableGrid;
 // Row 0 is the header; body row i is grid.rows[i-1]. null — nothing is edited.
 private active:{row:number,col:number}|null=null;
 private box:HTMLElement|null=null;
 private tableEl:HTMLTableElement|null=null;
 private cells:HTMLElement[][]=[];
 private view:EditorView|null=null;
 private addRowBtn:HTMLButtonElement|null=null;
 private delRowBtn:HTMLButtonElement|null=null;
 private addColBtn:HTMLButtonElement|null=null;
 private delColBtn:HTMLButtonElement|null=null;
 constructor(raw:string,readonly pos:number){super();this.raw=raw;this.grid=parseTable(raw);}
 private cols(){return this.grid.header.length;}
 // The document lines covered by the grid, read straight from the line
 // numbers — the syntax tree can still be the pre-change one while a commit
 // has just rewritten the lines. All widget generations share one grid
 // object (handed over by reference), so this reflects the live table.
 private docLines(){
  if(!this.view)return null;
  const count=serializeTable(this.grid).split('\n').length;
  const first=this.view.state.doc.lineAt(this.pos);
  if(first.number+count-1>this.view.state.doc.lines)return null;
  const lines:string[]=[];
  for(let i=0;i<count;i++)lines.push(this.view.state.doc.line(first.number+i).text);
  return lines.join('\n');
 }
 // Grid cells are addressed with the visual row number: 0 is the header.
 private text(row:number,col:number){return row===0?this.grid.header[col]:this.grid.rows[row-1][col];}
 private setText(row:number,col:number,value:string){if(row===0)this.grid.header[col]=value;else this.grid.rows[row-1][col]=value;}
 eq(other:TableBlock){
  if(other===this)return true;
    // CodeMirror asks the previously rendered widget (this) whether it matches
  // the fresh decoration (other), then keeps the fresh object while reusing
  // this widget's DOM. The DOM always mirrors this.grid (the input handler
  // writes every keystroke there), so the grid serialization is the honest
  // comparison — this.raw goes stale across widget generations. On a match
  // the whole live state (grid, session, node references) is handed to the
  // kept widget, and the caret never jumps while typing.
  if(this.pos===other.pos && this.docLines()===serializeTable(this.grid)){
   other.raw=this.raw;other.grid=this.grid;other.active=this.active;other.box=this.box;other.tableEl=this.tableEl;other.cells=this.cells;other.view=this.view;other.addRowBtn=this.addRowBtn;other.delRowBtn=this.delRowBtn;other.addColBtn=this.addColBtn;other.delColBtn=this.delColBtn;return true;
  }
  return false;
 }
 private cellEl(tag:string,row:number,col:number,editing=false){
  const el=document.createElement(tag);
  el.dataset.row=String(row);el.dataset.col=String(col);
  el.style.textAlign=this.grid.align[col]||'left';
  if(editing){el.contentEditable='plaintext-only';el.classList.add('table-active');el.textContent=this.text(row,col);}
  // Inline markdown (`**bold**`, `*italic*`, `code`, …) is rendered inside
  // each resting cell; `parseInline` escapes raw HTML, so cells stay inert.
  else el.innerHTML=marked.parseInline(this.text(row,col)) as string;
  el.onmousedown=e=>{
   if(e.altKey||this.active&&this.active.row===row&&this.active.col===col)return;
   e.preventDefault();this.beginEdit(row,col,e.clientX,e.clientY);
  };
  return el;
 }
 private buildTable(){
  const table=document.createElement('table');
  const head=document.createElement('thead'),body=document.createElement('tbody');
  const headRow=document.createElement('tr');
  this.cells=[this.grid.header.map((_,col)=>{const el=this.cellEl('th',0,col);headRow.append(el);return el;})];
  head.append(headRow);
  this.grid.rows.forEach((_,index)=>{
   const tr=document.createElement('tr');
   const row=this.cells.length;
   this.cells.push(this.grid.header.map((_,col)=>{const el=this.cellEl('td',row,col);tr.append(el);return el;}));
   body.append(tr);
  });
  table.append(head,body);
  table.oninput=()=>{console.log('INPUT active='+JSON.stringify(this.active));if(!this.active||!this.tableEl)return;const el=this.cells[this.active.row][this.active.col];this.setText(this.active.row,this.active.col,el.textContent??'');this.commit();};
  table.onkeydown=e=>this.onKey(e);
  table.addEventListener('paste',e=>{
   if(!this.active)return;
   e.preventDefault();
   document.execCommand('insertText',false,e.clipboardData?.getData('text/plain')??'');
  });
  table.addEventListener('focusout',e=>{
   if(!this.active)return;
   const to=e.relatedTarget as Node|null;
   if(to&&this.tableEl?.contains(to))return;
   this.finish();
  });
  return table;
 }
 toDOM(view:EditorView){
  console.log('TODOM');this.view=view;
  const box=document.createElement('div');box.className='rendered-block table-block';
  const bar=document.createElement('div');bar.className='table-toolbar';
  const mk=(target:HTMLButtonElement|null,keep:(b:HTMLButtonElement)=>void,text:string,title:string,run:()=>void)=>{
   const b=document.createElement('button');b.type='button';b.textContent=text;b.title=title;
   b.onmousedown=e=>e.preventDefault();
   b.onclick=e=>{e.stopPropagation();run();};
   keep(b);bar.append(b);return b;
  };
  this.addRowBtn=mk(this.addRowBtn,b=>this.addRowBtn=b,'+ строка','Добавить строку ниже текущей',()=>this.structure(()=>{this.grid.rows.splice(this.active?this.active.row:0,0,new Array(this.cols()).fill(''));},this.active?{row:this.active.row+1,col:this.active.col}:{row:1,col:0}));
  this.delRowBtn=mk(this.delRowBtn,b=>this.delRowBtn=b,'− строка','Удалить текущую строку',()=>this.structure(()=>{if(this.grid.rows.length<=1)return;const at=this.active?this.active.row-1:0;this.grid.rows.splice(at,1);},this.active?{row:Math.max(1,this.active.row-1),col:this.active.col}:{row:1,col:0}));
  this.addColBtn=mk(this.addColBtn,b=>this.addColBtn=b,'+ столбец','Добавить столбец справа от текущего',()=>this.structure(()=>{const at=this.active?this.active.col+1:this.cols();this.grid.header.splice(at,0,'');this.grid.rows.forEach(row=>row.splice(at,0,''));this.grid.align.splice(at,0,null);},this.active?{row:this.active.row,col:this.active.col+1}:{row:1,col:0}));
  this.delColBtn=mk(this.delColBtn,b=>this.delColBtn=b,'− столбец','Удалить текущий столбец',()=>this.structure(()=>{if(this.cols()<=1)return;const at=this.active?this.active.col:this.cols()-1;this.grid.header.splice(at,1);this.grid.rows.forEach(row=>row.splice(at,1));this.grid.align.splice(at,1);},this.active?{row:this.active.row,col:Math.max(0,this.active.col-1)}:{row:1,col:0}));
  this.box=box;
  this.tableEl=this.buildTable();
  box.append(bar,this.tableEl);
  this.syncButtons();
  return box;
 }
 private syncButtons(){
  if(this.delRowBtn)this.delRowBtn.disabled=this.grid.rows.length<=1;
  if(this.delColBtn)this.delColBtn.disabled=this.cols()<=1;
 }
 // Structural edits rebuild the widget DOM from the grid and put the caret
 // back into the (adjusted) current cell. The session marker survives until
 // commit(): the comparing widget must see an active session, or the stale
 // raw on its side would make CodeMirror rebuild the whole table DOM.
 private structure(mutate:()=>void,caret:{row:number,col:number}){
  mutate();
  if(this.active&&(this.active.row>this.grid.rows.length||this.active.col>=this.cols()))this.active=null;
  const fresh=this.buildTable();
  this.tableEl!.replaceWith(fresh);
  this.tableEl=fresh;
  this.syncButtons();
  this.commit();
  this.beginEdit(Math.min(caret.row,this.grid.rows.length),Math.min(caret.col,this.cols()-1));
 }
 private beginEdit(row:number,col:number,x?:number,y?:number){
  this.finish();
  row=Math.max(0,Math.min(row,this.grid.rows.length));
  col=Math.max(0,Math.min(col,this.cols()-1));
  this.active={row,col};
  const el=this.cells[row][col];
  el.contentEditable='plaintext-only';el.classList.add('table-active');
  el.textContent=this.text(row,col);
  el.focus();
  const selection=getSelection();
  const range=typeof x==='number'&&typeof y==='number'?(document as Document&{caretRangeFromPoint?(x:number,y:number):Range|null}).caretRangeFromPoint?.(x,y):null;
  if(range&&el.contains(range.startContainer)){selection?.removeAllRanges();selection?.addRange(range);}
  else{selection?.selectAllChildren(el);selection?.collapseToEnd();}
 }
 // Renders the edited cell back as markdown and drops the editing session.
 private finish(){
  if(!this.active)return;
  const{row,col}=this.active;
  const el=this.cells[row][col];
  this.setText(row,col,el.textContent??'');
  this.active=null;
  el.contentEditable='false';el.classList.remove('table-active');
  el.innerHTML=marked.parseInline(this.text(row,col)) as string;
  el.style.textAlign=this.grid.align[col]||'left';
  this.commit();
 }
 // Rewrites the table's lines in the document from the grid; the resulting
 // re-decoration adopts this live widget, so the DOM survives.
 private commit(){
  if(!this.view)return;
  const md=serializeTable(this.grid);console.log('COMMIT md='+JSON.stringify(md)+' raw='+JSON.stringify(this.raw));
  if(md===this.raw)return;
  this.raw=md;
  let from=-1,to=-1;
  syntaxTree(this.view.state).iterate({enter:node=>{
   if(node.name==='Table'&&node.from<=this.pos&&this.pos<node.to){from=node.from;to=node.to;return false;}
  }});
  if(from<0)return;
  this.view.dispatch({changes:{from,to,insert:md}});
 }
 private tableRange():{from:number,to:number}|null{
  if(!this.view)return null;
  let found:null|{from:number,to:number}=null;
  syntaxTree(this.view.state).iterate({enter:node=>{
   if(node.name==='Table'&&node.from<=this.pos&&this.pos<node.to){found={from:node.from,to:node.to};return false;}
  }});
  return found;
 }
 private caretOffset(){
  const selection=getSelection();
  if(!selection||!selection.rangeCount||!selection.isCollapsed)return null;
  const range=selection.getRangeAt(0),el=this.active?this.cells[this.active.row][this.active.col]:null;
  if(!el||!el.contains(range.startContainer))return null;
  const probe=document.createRange();
  probe.selectNodeContents(el);
  probe.setEnd(range.endContainer,range.endOffset);
  return probe.toString().length;
 }
 private setCaretOffset(el:HTMLElement,offset:number){
  const selection=getSelection();
  if(!selection)return;
  selection.selectAllChildren(el);
  selection.collapseToEnd();
  if(offset<=0)return;
  let rest=offset;
  const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
  for(let node=walker.nextNode();node&&rest>0;node=walker.nextNode()){
   const text=node.textContent!;
   if(text.length>=rest){selection.getRangeAt(0).setEnd(node,rest);selection.getRangeAt(0).collapse(false);return;}
   rest-=text.length;
  }
 }
 private move(row:number,col:number,caret:'start'|'end'|number){
  row=Math.max(0,Math.min(row,this.grid.rows.length));
  col=Math.max(0,Math.min(col,this.cols()-1));
  this.beginEdit(row,col);
  const el=this.cells[row][col],selection=getSelection();
  if(typeof caret==='number')this.setCaretOffset(el,caret);
  else if(caret==='start'){selection?.selectAllChildren(el);selection?.collapseToStart();}
  else{selection?.selectAllChildren(el);selection?.collapseToEnd();}
 }
 private exitToDoc(){
  const range=this.tableRange();
  if(range&&this.view)this.view.dispatch({selection:{anchor:range.to}});
  this.view?.focus();
 }
 private onKey(event:KeyboardEvent){
  if(!this.active)return;
  const{row,col}=this.active;
  const keep=this.caretOffset();
  switch(event.key){
   case 'Tab':
    event.preventDefault();
    if(event.shiftKey){
     if(col>0)this.move(row,col-1,'end');
     else if(row>0)this.move(row-1,this.cols()-1,'end');
    }else if(col<this.cols()-1)this.move(row,col+1,'start');
    else this.structure(()=>{this.grid.rows.splice(row,0,new Array(this.cols()).fill(''));},{row:row+1,col:0});
    return;
   case 'Enter':
    event.preventDefault();
    if(event.shiftKey){this.finish();this.exitToDoc();}
    else if(row<this.grid.rows.length)this.move(row+1,col,keep??'start');
    else this.structure(()=>{this.grid.rows.push(new Array(this.cols()).fill(''));},{row:row+1,col});
    return;
   case 'ArrowLeft':{
    if(keep===0&&col>0){event.preventDefault();this.move(row,col-1,'end');}
    return;
   }
   case 'ArrowRight':{
    const length=this.cells[row][col].textContent?.length??0;
    if(keep===length&&col<this.cols()-1){event.preventDefault();this.move(row,col+1,'start');}
    return;
   }
   case 'ArrowUp':
    event.preventDefault();
    if(row===0){this.finish();if(this.view)this.view.dispatch({selection:{anchor:this.pos}});this.view?.focus();}
    else this.move(row-1,col,keep??'start');
    return;
   case 'ArrowDown':
    event.preventDefault();
    if(row<this.grid.rows.length)this.move(row+1,col,keep??'start');
    else this.structure(()=>{this.grid.rows.push(new Array(this.cols()).fill(''));},{row:row+1,col});
    return;
   case 'Escape':
    event.preventDefault();
    this.finish();
    this.exitToDoc();
    return;
  }
 }
 ignoreEvent(){return true;}
}
// A wiki link passes its raw note name to the extension host, which resolves
// it against the file system; browser href normalization would mangle
// Cyrillic names and split `#fragments` off, so no href is assigned.
class LinkWidget extends WidgetType {
 constructor(readonly label:string,readonly href:string,readonly wiki=false){super();}
 eq(other:LinkWidget){return this.label===other.label && this.href===other.href && this.wiki===other.wiki;}
 toDOM(){const a=document.createElement('a');a.textContent=this.label;a.title=this.href;
 if(!this.wiki)a.href=this.href;
 // Alt+click is reserved for planting extra cursors.
 a.onclick=e=>{if(e.altKey){e.preventDefault();return;}e.preventDefault();api.postMessage(this.wiki?{type:'openWiki',target:this.href}:{type:'openLink',href:this.href});};return a;}
 ignoreEvent(){return true;}
}
let imageSources:Record<string,string>={};
const imagesChanged=StateEffect.define<void>();
class ImageWidget extends WidgetType {
 constructor(readonly alt:string,readonly src:string,readonly title:string,readonly pos:number){super();}
 eq(other:ImageWidget){return this.alt===other.alt && this.src===other.src && this.title===other.title && this.pos===other.pos;}
 toDOM(view:EditorView){
  const box=document.createElement('span');box.className='markdown-image';
  box.title=this.title||'Нажмите, чтобы редактировать изображение';
  const edit=()=>{view.dispatch({selection:{anchor:this.pos}});view.focus();};
  box.onclick=e=>{if(!e.altKey)edit();};
  const unavailable=()=>{box.classList.add('image-unavailable');box.textContent=`Не удалось загрузить изображение${this.alt?`: ${this.alt}`:''}`;view.requestMeasure();};
  if(this.src){
   const img=document.createElement('img');img.alt=this.alt;
   if(this.title)img.title=this.title;
   img.onload=()=>view.requestMeasure();img.onerror=unavailable;
   img.src=this.src;box.append(img);
  }else unavailable();
  return box;
 }
 ignoreEvent(){return true;}
}
// Maps highlight.js HTML back to text offsets so the same colors can decorate
// the raw source while a code block is being edited.
function highlightSpans(html:string){
 const spans:{from:number,to:number,classes:string[]}[]=[];
 // The parser discards whitespace before its implied <head>, so a block whose
 // content starts with a blank line would lose that newline and shift every
 // span left. A sentinel character keeps it; the walk starts at -1 to skip it.
 const root=new DOMParser().parseFromString('x'+html,'text/html').body;
 let offset=-1;
 const walk=(node:Node)=>{
  if(node.nodeType===3){offset+=node.textContent!.length;return;}
  const classes=node.nodeType===1?(node as Element).getAttribute('class'):null;
  const start=offset;
  node.childNodes.forEach(walk);
  if(classes && offset>start)spans.push({from:start,to:offset,classes:classes.split(/\s+/)});
 };
 walk(root);
 return spans;
}
// Extended autolinks keep trailing punctuation and unbalanced parens out of the href.
function trimUrl(raw:string){
 let url=raw,depth=0;
 for(let i=0;i<url.length;i++){
  if(url[i]==='(')depth++;
  else if(url[i]===')'&&depth===0){url=url.slice(0,i);break;}
  else if(url[i]===')')depth--;
 }
 return url.replace(/[.,;:!?'"]+$/,'');
}
// TODO highlighting, ported from the obsidian-todo plugin: a paragraph whose
// first line starts with a keyword gets a colored band over all its lines,
// while a keyword inside a paragraph highlights from the marker to the end of
// its sentence — the first `.` (kept) or `)` (dropped), whichever comes first.
interface TodoRule{id:string,keyword:string,bg:string,fg:string}
const todoRules=([
 {id:'todo',keyword:'TODO:',bg:'#ffbd2a',fg:'#ffffff'},
 {id:'tudu',keyword:'ТУДУ:',bg:'#ffbd2a',fg:'#ffffff'},
 {id:'fixme',keyword:'FIXME:',bg:'#f06292',fg:'#ffffff'},
] as TodoRule[]).sort((a,b)=>b.keyword.length-a.keyword.length);
// Headings, quotes, lists, fences and thematic breaks end a paragraph; the
// scanner walks frontmatter and fenced code without highlighting them.
function isTodoBoundary(line:string){
 const trimmed=line.trimStart();
 return !trimmed||/^#{1,6}\s/.test(trimmed)||/^>/.test(trimmed)||/^[-*+]\s+\[[ xX]\]\s+/.test(trimmed)||/^[-*+]\s+/.test(trimmed)||/^\d+[.)]\s+/.test(trimmed)||/^(`{3,}|~{3,})/.test(trimmed)||/^---\s*$/.test(trimmed)||/^\*\*\*\s*$/.test(trimmed)||/^___\s*$/.test(trimmed);
}
function todoSentenceEnd(text:string,from:number,scanFrom:number){
 let end=text.length;
 for(let i=scanFrom;i<text.length;i++){
  if(text[i]==='.'){end=i+1;break;}
  if(text[i]===')'){end=i;break;}
 }
 while(end>from&&/\s/.test(text[end-1]))end--;
 return end;
}
function todoInlineMatches(text:string){
 const found:{from:number,to:number,rule:TodoRule}[]=[];
 for(const rule of todoRules){
  let searchFrom=0;
  for(;;){
   const index=text.indexOf(rule.keyword,searchFrom);
   if(index===-1)break;
   const end=todoSentenceEnd(text,index,index+rule.keyword.length);
   found.push({from:index,to:end,rule});
   searchFrom=Math.max(end,index+rule.keyword.length);
  }
 }
 const matches:typeof found=[];let lastEnd=-1;
 for(const match of [...found].sort((a,b)=>a.from-b.from||b.to-b.from-(a.to-a.from))){
  if(match.from>=lastEnd&&match.to>match.from){matches.push(match);lastEnd=match.to;}
 }
 return matches;
}
// YAML frontmatter opens with `---` on line 1 and closes with a `---`/`...`
// line; without a closer the whole document counts as frontmatter. scanTodo
// skips the same block, and decorate styles it as YAML.
function frontmatterBlock(doc:Text){if(doc.line(1).text.trim()!=='---')return null;
 for(let line=2;line<=doc.lines;line++){
  const trimmed=doc.line(line).text.trim();
  if(trimmed==='---'||trimmed==='...')return{end:doc.line(line).to,last:line,closed:true};
 }
 return{end:doc.length,last:doc.lines,closed:false};
}
function scanTodo(doc:Text){
 const paragraphs:{lineNumbers:number[],rule:TodoRule}[]=[],inline:{from:number,to:number,rule:TodoRule}[]=[];
 const pushInline=(ln:number)=>{const docLine=doc.line(ln);for(const m of todoInlineMatches(docLine.text))inline.push({from:docLine.from+m.from,to:docLine.from+m.to,rule:m.rule});};
 let lineNumber=1,inFrontmatter=doc.line(1).text.trim()==='---',fence:{char:string,length:number}|null=null;
 while(lineNumber<=doc.lines){
  const line=doc.line(lineNumber).text,trimmed=line.trim();
  if(inFrontmatter){if(lineNumber>1&&(trimmed==='---'||trimmed==='...'))inFrontmatter=false;lineNumber++;continue;}
  if(fence){
   const escaped=fence.char==='`'?'\\`':'~';
   if(new RegExp(`^${escaped}{${fence.length},}\\s*$`).test(trimmed))fence=null;
   lineNumber++;continue;
  }
  const opening=/^(`{3,}|~{3,})/.exec(trimmed);
  if(opening){fence={char:opening[1][0],length:opening[1].length};lineNumber++;continue;}
  if(!trimmed){lineNumber++;continue;}
  // Headings, quotes, lists and thematic breaks never form highlighted
  // paragraphs, but their lines still get inline markers.
  if(isTodoBoundary(line)){pushInline(lineNumber);lineNumber++;continue;}
  const lines=[lineNumber];
  let cursor=lineNumber+1;
  while(cursor<=doc.lines){
   const current=doc.line(cursor).text,currentTrimmed=current.trim();
   if(!currentTrimmed||isTodoBoundary(current)||/^(`{3,}|~{3,})/.test(currentTrimmed))break;
   lines.push(cursor);cursor++;
  }
  const rule=todoRules.find(r=>line.startsWith(r.keyword));
  if(rule)paragraphs.push({lineNumbers:lines,rule});
  else for(const ln of lines)pushInline(ln);
  lineNumber=cursor;
 }
 return{paragraphs,inline};
}
function decorate(state:EditorState):DecorationSet {
 const started=performance.now();
 const ranges:ReturnType<Decoration['range']>[]=[];
 // Ranges swallowed by replacement widgets and code spans/blocks: wiki syntax
 // found there must stay literal text instead of nesting another widget.
 const hidden:{from:number,to:number}[]=[],codeRanges:{from:number,to:number}[]=[];
 const replaceRange=(deco:Decoration,from:number,to:number)=>{ranges.push(deco.range(from,to));hidden.push({from,to});};
 let images:Map<string,Tokens.Image>|undefined;
 const block=frontmatterBlock(state.doc), frontmatter=block?block.end:0;
 const active=(from:number,to:number)=>state.selection.ranges.some(r=>r.from<=to && r.to>=from);
 syntaxTree(state).iterate({enter(node){
  const {from,to,name}=node;
  // Frontmatter is styled by its own YAML rules below; the grammar sees
  // thematic breaks and setext underlines there, which would hide the `---`
  // delimiters, and would widgetize links inside the fields.
  if(to<=frontmatter)return false;
  // Single newlines stay visible line breaks (Obsidian-style): paragraph lines
  // are never joined into one visual line.
  if(name==='Link'){
   const token=marked.lexer(state.doc.sliceString(from,to),{gfm:true})[0];
   const link=token?.type==='paragraph'?token.tokens?.find(t=>t.type==='link'):undefined;
   if(link?.type==='link' && !active(state.doc.lineAt(from).from,state.doc.lineAt(to).to)){
    replaceRange(Decoration.replace({widget:new LinkWidget(link.text,link.href)}),from,to);return false;
   }
  }
  if(name==='URL' || name==='Autolink'){
   if(!active(state.doc.lineAt(from).from,state.doc.lineAt(to).to)){
    const inner=state.doc.sliceString(from,to);
    const url=trimUrl(name==='Autolink'?inner.slice(1,-1):inner);
    if(url && (name==='Autolink' || /^(https?:\/\/|www\.)/i.test(url))){
     const href=/^https?:/i.test(url)?url:`https://${url}`;
     const end=name==='Autolink'?to:from+url.length;
     replaceRange(Decoration.replace({widget:new LinkWidget(url,href)}),from,end);
    }
   }
   return false;
  }
  if(name==='Image'){
   if(!active(state.doc.lineAt(from).from,state.doc.lineAt(to).to)){
    if(!images){
     images=new Map();
     marked.walkTokens(marked.lexer(state.doc.toString()),token=>{if(token.type==='image')images!.set(token.raw,token as Tokens.Image);});
    }
    const token=images.get(state.doc.sliceString(from,to));
    if(token){
     const src=Object.hasOwn(imageSources,token.href)?imageSources[token.href]:'';
     replaceRange(Decoration.replace({widget:new ImageWidget(token.text,src,token.title||'',from)}),from,to);
    }
   }
   return false;
  }
  if(name==='Table'){
   // Tables are edited in place inside the widget, so unlike every other
   // block they never fall back to their raw source under the cursor.
   replaceRange(Decoration.replace({widget:new TableBlock(state.doc.sliceString(from,to),from),block:true}),from,to);return false;
  }
  if(name==='FencedCode' || name==='CodeBlock'){
   codeRanges.push({from,to});
   const raw=state.doc.sliceString(from,to);
   const code=mermaidSource(raw);
   if(code!==null && !active(from,to)){
    replaceRange(Decoration.replace({widget:new Diagram(code,from),block:true}),from,to);
    return false;
   }
   const puml=plantumlSource(raw);
   if(puml!==null && !active(from,to)){
    replaceRange(Decoration.replace({widget:new PlantUml(puml,from),block:true}),from,to);
    return false;
   }
   // Blocks without a renderer stay as source: line numbers and fences stay
   // visible, highlight.js colors the content lines.
   const first=state.doc.lineAt(from), last=state.doc.lineAt(to);
   for(let line=first;line.from<=to;){
    ranges.push(Decoration.line({class:'code-source'}).range(line.from));
    if(line.number===state.doc.lines)break;line=state.doc.line(line.number+1);
   }
   if(name==='FencedCode'){
    ranges.push(Decoration.mark({class:'code-fence'}).range(first.from,first.to));
    if(last.number>first.number && /^(`{3,}|~{3,})\s*$/.test(last.text))ranges.push(Decoration.mark({class:'code-fence'}).range(last.from,last.to));
   }
   const fence=raw.match(/^[`~]{3,}/);
   const language=name==='FencedCode'&&fence?(raw.slice(fence[0].length,raw.indexOf('\n')===-1?raw.length:raw.indexOf('\n'))).trim().split(/\s+/)[0].toLowerCase():'';
   if(language && hljs.getLanguage(language) && last.number-first.number>=2){
    const contentFrom=state.doc.line(first.number+1).from, contentTo=state.doc.line(last.number-1).to;
    const source=state.doc.sliceString(contentFrom,contentTo);
    const spans=highlightSpans(hljs.highlight(source,{language,ignoreIllegals:true}).value);
    for(const span of spans)if(span.to>span.from)ranges.push(Decoration.mark({class:span.classes.join(' ')}).range(contentFrom+span.from,contentFrom+span.to));
   }
   return false;
  }
  if(name==='HorizontalRule'){
   // The line draws as a rule until the cursor enters it.
   const line=state.doc.lineAt(from);
   if(!active(line.from,line.to)){
    ranges.push(Decoration.line({class:'markdown-hr'}).range(line.from));
    replaceRange(Decoration.replace({}),from,to);
   }
   return false;
  }
  const heading=/^ATXHeading([1-6])$/.exec(name);
  if(heading) ranges.push(Decoration.line({class:`h${heading[1]}`}).range(state.doc.lineAt(from).from));
  const classes:Record<string,string>={StrongEmphasis:'strong',Emphasis:'em',InlineCode:'code',Link:'link',Blockquote:'quote',Strikethrough:'strike'};
  if(name==='InlineCode')codeRanges.push({from,to});
  if(classes[name]) ranges.push(Decoration.mark({class:classes[name]}).range(from,to));
  if(['HeaderMark','EmphasisMark','CodeMark','QuoteMark','StrikethroughMark'].includes(name)){
   const line=state.doc.lineAt(from);
   // The separator between ATX marks and the title belongs to no syntax node,
   // so the hiding range has to swallow it explicitly (setext underlines end
   // at the line end and must not grow).
   let end=to;
   if(name==='HeaderMark' && /^ATXHeading/.test(node.node.parent?.name||''))while(end<line.to && /[ \t]/.test(state.doc.sliceString(end,end+1)))end++;
   if(!active(line.from,line.to)) replaceRange(Decoration.replace({}),from,end);
  }
 }});
 // The frontmatter block renders as a tinted YAML card: its delimiters stay
 // visible and each field key gets its own color, source text always remains
 // editable as-is.
 if(block)for(let ln=1;ln<=block.last;ln++){
  const line=state.doc.line(ln), classes=['frontmatter-line'];
  if(ln===1)classes.push('frontmatter-start');
  if(ln===block.last&&block.closed)classes.push('frontmatter-end');
  ranges.push(Decoration.line({class:classes.join(' ')}).range(line.from));
  if(ln===1||(ln===block.last&&block.closed))ranges.push(Decoration.mark({class:'frontmatter-delimiter'}).range(line.from,line.to));
  else{
   // A YAML key: an indented (optionally list-marked) word followed by a
   // colon; values, list items without a colon and `#` comments stay plain.
   const key=/^[\t ]*(?:- )?([^\s:#][^:#]*?)(?=[ \t]*:)/.exec(line.text);
   if(key)ranges.push(Decoration.mark({class:'frontmatter-key'}).range(line.from+key[0].length-key[1].length,line.from+key[0].length));
  }
 }
 // Wiki links `[[target]]` / `[[target|label]]` render like links until the
 // cursor touches their line. The raw markdown parser never produces a node
 // for them, so they are scanned per line; `![[…]]` embeds never count.
 const wiki=/\[\[([^\[\]\n]+)\]\]/g;
 for(let ln=1;ln<=state.doc.lines;ln++){
  const line=state.doc.line(ln);
  if(line.from<frontmatter)continue;
  wiki.lastIndex=0;
  for(let match=wiki.exec(line.text);match;match=wiki.exec(line.text)){
   const from=line.from+match.index,to=from+match[0].length;
   if(match.index>0&&/[!\[]/.test(line.text[match.index-1]))continue;
   if(codeRanges.some(r=>r.from<=from&&to<=r.to)||hidden.some(r=>r.from<to&&from<r.to))continue;
   const content=match[1],bar=content.indexOf('|');
   const target=(bar<0?content:content.slice(0,bar)).trim();
   if(!target)continue;
   const label=(bar<0?target:content.slice(bar+1).trim())||target;
   if(active(line.from,line.to))ranges.push(Decoration.mark({class:'link'}).range(from,to));
   else replaceRange(Decoration.replace({widget:new LinkWidget(label,target,true)}),from,to);
  }
 }
 const todo=scanTodo(state.doc);
 for(const match of todo.paragraphs){
  // Every paragraph line renders as its own visual line, so the band is a
  // per-line decoration: the first line rounds the top, the last the bottom.
  match.lineNumbers.forEach((lineNumber,i)=>{
   const classes=['todo-paragraph-highlight','todo-rule-'+match.rule.id];
   if(i===0)classes.push('todo-paragraph-start');
   if(i===match.lineNumbers.length-1)classes.push('todo-paragraph-end');
   ranges.push(Decoration.line({class:classes.join(' ')}).range(state.doc.line(lineNumber).from));
  });
 }
 for(const m of todo.inline)ranges.push(Decoration.mark({class:`todo-paragraph-highlight todo-paragraph-inline todo-rule-${m.rule.id}`}).range(m.from,m.to));
 const ms=performance.now()-started;
 if(ms>50)log(`пересчёт оформления затянулся: ${Math.round(ms)} мс (строк: ${state.doc.lines}, декораций: ${ranges.length})`);
 return Decoration.set(ranges,true);
}
const live=StateField.define<DecorationSet>({
 create:decorate,
 update(value,tr){
  // Background parsing advances the tree without changing the document or cursor.
  return tr.docChanged||tr.selection||tr.effects.some(effect=>effect.is(imagesChanged))||syntaxTree(tr.startState)!==syntaxTree(tr.state)?decorate(tr.state):value;
 },
 provide:f=>EditorView.decorations.from(f),
});
// Resolve vertical movement in source coordinates before replacement widgets can
// make CodeMirror skip an entire fenced block. Every cursor crosses the block on
// its own; with Shift the move extends each range instead of replacing it.
function moveThroughCode(view:EditorView, direction:number, extend=false):boolean {
 const {state}=view;
 let touchesCode=false;
 for(const range of state.selection.ranges){
  const line=state.doc.lineAt(range.head), number=line.number+direction;
  if(number<1 || number>state.doc.lines)continue;
  const target=state.doc.line(number);
  syntaxTree(state).iterate({from:Math.min(line.from,target.from),to:Math.max(line.to,target.to),enter(node){
   if(node.name==='FencedCode' || node.name==='CodeBlock'){touchesCode=true;return false;}
  }});
 }
 if(!touchesCode)return false;
 const ranges=state.selection.ranges.map(range=>{
  const line=state.doc.lineAt(range.head), number=line.number+direction;
  if(number<1 || number>state.doc.lines)return range;
  const target=state.doc.line(number);
  const head=target.from+Math.min(range.head-line.from,target.length);
  return extend?EditorSelection.range(range.anchor,head):EditorSelection.cursor(head);
 });
 view.dispatch({selection:EditorSelection.create(ranges,state.selection.mainIndex),scrollIntoView:true});
 return true;
}
const codeNavigation=keymap.of([
 {key:'ArrowUp',run:view=>moveThroughCode(view,-1),shift:view=>moveThroughCode(view,-1,true)},
 {key:'ArrowDown',run:view=>moveThroughCode(view,1),shift:view=>moveThroughCode(view,1,true)},
]);
// Ctrl+Shift+ArrowUp/Down grows the cursor column like in the regular editor
// (Ctrl+Alt stays bound by the default keymap); Escape folds everything back
// to one cursor.
const multiCursorKeys=keymap.of([
 {key:'Mod-Shift-ArrowUp',run:addCursorAbove},
 {key:'Mod-Shift-ArrowDown',run:addCursorBelow},
]);
// Mod-b toggles `**bold**` around every selection range. Edge whitespace
// stays outside the stars (Markdown ignores a delimiter next to a space); a
// range that already carries the stars loses them, so the key works both ways.
// An empty caret gets an empty pair to type into.
function toggleStrong(view:EditorView){
  const{state}=view;
  const changes=state.changeByRange(range=>{
    if(range.empty)return{range:EditorSelection.cursor(range.from+2),changes:{from:range.from,insert:'****'}};
    let{from,to}=range;
    const selected=state.sliceDoc(from,to);
    // Already bold: the stars are either inside the selection or hug it.
    if(selected.length>4&&selected.startsWith('**')&&selected.endsWith('**')){
      const changes=[{from:from,to:from+2},{from:to-2,to:to}];
      return{range:EditorSelection.range(from,to-4),changes};
    }
    if(state.sliceDoc(Math.max(0,from-2),from)==='**'&&state.sliceDoc(to,to+2)==='**'){
      const changes=[{from:from-2,to:from},{from:to,to:to+2}];
      return{range:EditorSelection.range(from-2,to-2),changes};
    }
    const lead=selected.match(/^\s*/)![0].length,trail=selected.slice(lead).match(/\s*$/)![0].length;
    from+=lead;to-=trail;
    const changes=[{from:from,to:from,insert:'**'},{from:to,to:to,insert:'**'}];
    return{range:EditorSelection.range(from+2,to+2),changes};
  });
  view.dispatch({...changes,scrollIntoView:true,userEvent:'input.bold'});
  return true;
}
// Alt+click plants an extra cursor and Alt+drag selects a column — one range
// per line between the press point and the pointer. This mirrors VS Code with
// Alt as the multi-cursor modifier; the rectangle math (tab-aware via
// findColumn) is ported from @codemirror/view's own column selection so tab
// stops line up the same way.
function pointerPos(view:EditorView,event:{clientX:number,clientY:number}){
 const offset=view.posAtCoords({x:event.clientX,y:event.clientY},false);
 const line=view.state.doc.lineAt(offset),off=offset-line.from;
 const ref=off===line.length?view.coordsAtPos(view.viewport.from):null;
 const col=ref?Math.round(Math.abs((ref.left-event.clientX)/view.defaultCharacterWidth)):countColumn(line.text,view.state.tabSize,off);
 return{line:line.number,col,off};
}
function rectangleRanges(state:EditorState,a:{line:number,col:number,off:number},b:{line:number,col:number,off:number}){
 const startLine=Math.min(a.line,b.line),endLine=Math.max(a.line,b.line);
 const startCol=Math.min(a.col,b.col),endCol=Math.max(a.col,b.col);
 const ranges:SelectionRange[]=[];
 for(let i=startLine;i<=endLine;i++){
  const line=state.doc.line(i);
  const start=findColumn(line.text,startCol,state.tabSize,true);
  if(start<0)ranges.push(EditorSelection.cursor(line.to));
  else ranges.push(EditorSelection.range(line.from+start,line.from+findColumn(line.text,endCol,state.tabSize)));
 }
 return ranges;
}
const altSelectionStyle=EditorView.mouseSelectionStyle.of((view,event:MouseEvent)=>{
 if(!(event.altKey&&event.button===0)||event.shiftKey||event.ctrlKey||event.metaKey)return null;
 let start=pointerPos(view,event),startSel=view.state.selection;
 return{
  update(update:ViewUpdate){
   if(update.docChanged){
    const line=update.state.doc.lineAt(update.changes.mapPos(update.startState.doc.line(start.line).from));
    start={line:line.number,col:start.col,off:Math.min(start.off,line.length)};
    startSel=startSel.map(update.changes);
   }
  },
  get(event,extend,multiple){
   const ranges=rectangleRanges(view.state,start,pointerPos(view,event));
   if(!ranges.length)return startSel;
   return multiple?EditorSelection.create(ranges.concat(startSel.ranges)):EditorSelection.create(ranges);
  }
 };
});
// Floating find/replace widget styled after the regular editor. The panel
// handles its own keys because CodeMirror keymaps only receive contentDOM
// events, never events from panel inputs.
let replaceShown=false;
function searchPanel(view:EditorView){
 const makeButton=(text:string,title:string,onclick:()=>void)=>{const node=document.createElement('button');node.type='button';node.className='rmd-btn';node.textContent=text;node.title=title;node.onclick=onclick;return node;};
 const find=document.createElement('input'),replace=document.createElement('input');
 for(const[node,placeholder] of [[find,'Найти'],[replace,'Заменить']] as const){node.className='rmd-input';node.placeholder=placeholder;node.spellcheck=false;}
 find.title='Enter — следующее совпадение, Shift+Enter — предыдущее, F3 — повтор поиска';
 find.setAttribute('main-field','true');
 replace.title='Enter — заменить текущее совпадение';
 const initial=getSearchQuery(view.state);
 find.value=initial.search;
 replace.value=initial.replace;
 const toggles:Record<'caseSensitive'|'wholeWord'|'regexp',HTMLButtonElement>={
  caseSensitive:makeButton('Aa','Учитывать регистр',()=>{toggles.caseSensitive.classList.toggle('on');commit(true);}),
  wholeWord:makeButton('ab','Только целые слова',()=>{toggles.wholeWord.classList.toggle('on');commit(true);}),
  regexp:makeButton('.*','Регулярное выражение',()=>{toggles.regexp.classList.toggle('on');commit(true);}),
 };
 for(const key of Object.keys(toggles) as (keyof typeof toggles)[]){
  toggles[key].classList.add('rmd-toggle');
  toggles[key].classList.toggle('on',initial[key]);
 }
 const counter=document.createElement('span');counter.className='rmd-count';
 const buildQuery=()=>new SearchQuery({search:find.value,replace:replace.value,caseSensitive:toggles.caseSensitive.classList.contains('on'),wholeWord:toggles.wholeWord.classList.contains('on'),regexp:toggles.regexp.classList.contains('on')});
 const sync=()=>{
  const query=getSearchQuery(view.state);
  find.classList.toggle('rmd-invalid',!!query.search&&!query.valid);
  // Typing must not be undone by a re-render triggered by the query itself.
  if(document.activeElement!==find&&document.activeElement!==replace){
   if(find.value!==query.search)find.value=query.search;
   if(replace.value!==query.replace)replace.value=query.replace;
  }
  for(const key of Object.keys(toggles) as (keyof typeof toggles)[])toggles[key].classList.toggle('on',query[key]);
  counter.textContent='';
  counter.classList.remove('no-match');
  if(!query.search||!query.valid)return;
  try{
   const head=view.state.selection.main.head;
   const cursor=query.getCursor(view.state.doc);
   let total=0,index=-1,after=-1;
   for(let result=cursor.next();!result.done;result=cursor.next()){
    total++;
    const{from,to}=result.value;
    if(from<=head&&to>=head)index=total;
    else if(index<0&&after<0&&from>=head)after=total;
   }
   if(total){
    if(index<0)index=after>0?after:1;
    counter.textContent=`${index} из ${total}`;
   }else{
    counter.textContent='Нет совпадений';
    counter.classList.add('no-match');
   }
  }catch{/* A regexp that can match the empty string cannot be counted. */}
 };
 const commit=(jump:boolean)=>{
  const query=buildQuery();
  const previous=view.state.selection.main;
  if(!query.eq(getSearchQuery(view.state)))view.dispatch({effects:setSearchQuery.of(query)});
  if(jump&&query.valid){
   // While typing, grow the match at the current spot like the regular
   // editor does; only jump ahead when the old position no longer matches.
   const nearby=query.getCursor(view.state.doc,previous.from,Math.min(view.state.doc.length,previous.from+query.search.length)).next();
   if(!nearby.done)view.dispatch({selection:{anchor:nearby.value.from,head:nearby.value.to},scrollIntoView:true});
   else{
    // findNext re-selects the query text while the input is focused
    // (selectSearchInput); undo that so typing keeps appending instead of
    // replacing the whole query with the next character.
    findNext(view);
    if(document.activeElement===find)find.setSelectionRange(find.value.length,find.value.length);
   }
  }
  sync();
 };
 find.addEventListener('input',()=>commit(true));
 replace.addEventListener('input',()=>commit(false));
 const replaceRow=document.createElement('div');replaceRow.className='rmd-search-row rmd-replace';
 const replaceWrap=document.createElement('div');replaceWrap.className='rmd-inputwrap';
 replaceWrap.append(replace);
 replaceRow.append(replaceWrap,makeButton('Заменить','Заменить текущее совпадение',()=>replaceNext(view)),makeButton('Заменить всё','Заменить все совпадения',()=>replaceAll(view)));
 const expand=makeButton(replaceShown?'▾':'▸','Показать или скрыть панель замены (Ctrl+H)',()=>{replaceShown=!replaceShown;placeReplace();});
 expand.classList.add('rmd-expand');
 function placeReplace(){replaceRow.style.display=replaceShown?'flex':'none';expand.textContent=replaceShown?'▾':'▸';}
 placeReplace();
 const wrap=document.createElement('div');wrap.className='rmd-inputwrap';
 wrap.append(find,toggles.caseSensitive,toggles.wholeWord,toggles.regexp);
 const row=document.createElement('div');row.className='rmd-search-row';
 row.append(expand,wrap,counter,
  makeButton('↑','Предыдущее совпадение (Shift+Enter)',()=>findPrevious(view)),
  makeButton('↓','Следующее совпадение (Enter)',()=>findNext(view)),
  makeButton('≡','Найти в выделенном',()=>selectMatches(view)),
  makeButton('✕','Закрыть (Escape)',()=>closeSearchPanel(view)));
 const root=document.createElement('div');root.className='rmd-search';
 root.append(row,replaceRow);
 // Buttons must not steal focus from the query inputs.
 root.onmousedown=(event)=>{if(event.target instanceof HTMLButtonElement)event.preventDefault();};
 root.onkeydown=event=>{
  const mod=event.ctrlKey||event.metaKey;
  if(event.key==='Enter'){event.preventDefault();if(event.target===replace)replaceNext(view);else if(event.shiftKey)findPrevious(view);else findNext(view);}
  else if(event.key==='Escape'){event.preventDefault();closeSearchPanel(view);}
  else if(event.key==='F3'){event.preventDefault();event.shiftKey?findPrevious(view):findNext(view);}
  else if(mod&&event.key.toLowerCase()==='g'){event.preventDefault();event.shiftKey?findPrevious(view):findNext(view);}
  else if(mod&&event.key.toLowerCase()==='f'){event.preventDefault();find.focus();find.select();}
  else if(mod&&event.key.toLowerCase()==='h'){event.preventDefault();replaceShown=true;placeReplace();replace.focus();replace.select();}
 };
 sync();
 return{dom:root,top:true,mount(){find.focus();find.select();},update(update:ViewUpdate){
  if(update.docChanged||update.selectionSet||update.transactions.some(transaction=>transaction.effects.some(effect=>effect.is(setSearchQuery))))sync();
 }};
}
let view:EditorView|undefined, version=0, pending=false, sent='', external=false, flushedAt=0;
// Native pasting relies on the browser's paste event, which reads the system
// clipboard. When another program (dictation, a clipboard manager) writes the
// clipboard and injects Ctrl+V, VS Code under Wayland can deliver the keydown
// but never fire the paste event — or fire it with an empty payload. The
// fallback notices that and asks the extension host, whose clipboard read
// always works, for the text.
let pasteTimer=0, pasteRequest=0, lastNativePasteAt=0;
let lastFallbackPaste={text:'',at:0};
// Dictation apps swap the clipboard in for the paste and restore the previous
// content right after (Handy: text set 200 ms before Ctrl+V, restored 60 ms
// after it). The fallback therefore asks the host for the clipboard on the
// very next tick — waiting even 100 ms would already read the restored text.
const PASTE_FALLBACK_MS=0, NATIVE_PASTE_GUARD_MS=750;
const clearPasteTimer=()=>{if(pasteTimer){clearTimeout(pasteTimer);pasteTimer=0;}};
const requestHostClipboard=()=>{
 clearPasteTimer();
 const requestId=++pasteRequest;
 log('нативная вставка не пришла — запрашиваю буфер у хоста');
 api.postMessage({type:'readClipboard',requestId});
};
// Route the text to whatever the user was editing: a table cell or a search
// input takes the text directly, anything else lands at the CodeMirror cursor.
const insertPastedText=(text:string)=>{
 if(!text)return;
 const el=document.activeElement;
 if(el instanceof HTMLElement && (el.closest('.table-block')||el.tagName==='INPUT'||(el.isContentEditable&&!view?.contentDOM.contains(el))))
  document.execCommand('insertText',false,text);
 else if(view){
  view.dispatch({...view.state.replaceSelection(text),scrollIntoView:true});
  view.focus();
 }
 lastFallbackPaste={text,at:performance.now()};
};
window.addEventListener('keydown',event=>{
 // VS Code's webview pre-script preventDefaults Ctrl+V (desktop Electron)
 // and re-pastes through a host relay; injected keys also arrive with a
 // garbage `code` but a correct `key`. Do not filter on defaultPrevented
 // or code — the fallback must arm whatever happens next.
 if(!(event.ctrlKey||event.metaKey)||event.altKey||event.shiftKey)return;
 if(event.key!=='v'&&event.key!=='V'&&event.code!=='KeyV')return;
 clearPasteTimer();
 pasteTimer=window.setTimeout(()=>{pasteTimer=0;requestHostClipboard();},PASTE_FALLBACK_MS);
},true);
window.addEventListener('paste',event=>{
 const data=event.clipboardData?.getData('text/plain')??'';
 // A native paste right after a fallback insert is the same physical
 // keypress echoing through VS Code's relay — and that relay may read the
 // clipboard after the dictation app already restored it. Swallow anything
 // within the guard window so the text is not inserted (or re-inserted
 // stale) twice.
 if(performance.now()-lastFallbackPaste.at<NATIVE_PASTE_GUARD_MS){
  event.preventDefault();event.stopPropagation();clearPasteTimer();return;
 }
 clearPasteTimer();
 if(!data){event.preventDefault();requestHostClipboard();return;}
 lastNativePasteAt=performance.now();
},true);
function flush(){
 if(!view||pending)return;
 const text=view.state.doc.toString();
 if(text===sent)return;
 pending=true;sent=text;flushedAt=performance.now();
 log(`правка отправлена: v${version}, ${text.length} символов`);
 api.postMessage({type:'edit',text,version});
}
window.addEventListener('message',({data})=>{
 if(data.type==='clipboard'){
  if(typeof data.text==='string'&&(data.requestId===pasteRequest||data.requestId===-1)){
   // The command answer (-1) cancels and stales any fallback request that
   // the same keypress armed, so the text is not inserted twice.
   if(data.requestId===-1){clearPasteTimer();pasteRequest++;}
   else if(data.requestId!==pasteRequest)return;
   // A native paste may have completed while the host answer was in flight.
   if(performance.now()-lastNativePasteAt<NATIVE_PASTE_GUARD_MS){log('текст от хоста пришёл после нативной вставки — пропускаю');return;}
   if(data.text===lastFallbackPaste.text&&performance.now()-lastFallbackPaste.at<NATIVE_PASTE_GUARD_MS)return;
   log(`вставляю текст от хоста (запрос ${data.requestId}): ${data.text.length} символов`);
   insertPastedText(data.text);
  }
  return;
 }
 if(data.type==='plantuml'&&typeof data.code==='string'){
  const uri=typeof data.uri==='string'?data.uri:'';
  plantumlResults.set(data.code,uri);plantumlPending.delete(data.code);
  for(const deliver of plantumlWaiters.get(data.code)??[])deliver(uri);
  plantumlWaiters.delete(data.code);
  return;
 }
 if((data.type==='ack'||data.type==='document') && data.imageSources){
  imageSources=data.imageSources;
  if(view)view.dispatch({effects:imagesChanged.of()});
 }
 if(data.type==='insertTable'){
  if(!view)return;
  const pos=view.state.selection.main.head;
  // A table needs a blank line before it; at a non-empty line, add one.
  const prefix=view.state.doc.lineAt(pos).text.length?'\n':'';
  const md=`${prefix}| | |\n| --- | --- |\n| | |\n`;
  view.dispatch({changes:{from:pos,insert:md},selection:{anchor:pos+prefix.length+2},scrollIntoView:true});
  view.focus();
  return;
 }
 if(data.type==='font'){
  if(data.fontFamily)document.body.style.setProperty('--rmd-font-family',String(data.fontFamily));
  if(data.fontSize)document.body.style.setProperty('--rmd-font-size',`${data.fontSize}px`);
  return;
 }
 if(data.type==='ack'){version=data.version;pending=false;log(`подтверждение v${data.version} за ${flushedAt?Math.round(performance.now()-flushedAt):-1} мс`);flush();return;}
 if(data.type!=='document')return;
 version=data.version;pending=false;sent=data.text;external=true;
 if(view){
  if(view.state.doc.toString()!==data.text){
   const cursor=view.state.selection.main.head;
   log(`получен документ v${data.version} с отличиями — ПОЛНАЯ замена ${data.text.length} символов, курсор был ${cursor}`);
   view.dispatch({changes:{from:0,to:view.state.doc.length,insert:data.text}});
   log(`курсор после полной замены: ${view.state.selection.main.head}${view.hasFocus?'':' (фокус вне редактора)'}`);
  }else log(`получен документ v${data.version} без отличий`);
 }
 else{log(`получен документ v${data.version}, ${data.text.length} символов — создаю редактор`);
   view=new EditorView({parent:document.querySelector('#editor')!,state:EditorState.create({doc:data.text,extensions:[
    // Multiple selections collapse back to one range unless the facet is on.
    EditorState.allowMultipleSelections.of(true),
    markdown({extensions:[GFM]}),
    // Russian labels for the goto-line panel and search announcements.
    EditorState.phrases.of({'Go to line':'Перейти к строке','go':'Перейти','current match':'текущее совпадение','on line':'в строке','no match':'совпадений нет','replaced $ matches':'заменено совпадений: $','replaced match on line $':'заменено совпадение в строке $'}),
    search({top:true,createPanel:searchPanel}),
    // Drawn selections render every range as a background strip: the browser
    // paints only one native selection range, so secondary ones would be
    // invisible, and the cursor layer draws a caret per cursor.
    drawSelection(),
    highlightSelectionMatches(),
    history(),lineNumbers(),codeNavigation,multiCursorKeys,
    EditorView.clickAddsSelectionRange.of(event=>event.altKey&&event.button===0&&!event.shiftKey),
    altSelectionStyle,
    keymap.of([...searchKeymap,{key:'Mod-h',run:v=>{replaceShown=true;return openSearchPanel(v);}},...defaultKeymap,...historyKeymap]),
    // Mod-b is bound ahead of the default keymap: the browser's own bold
    // (contenteditable execCommand) must never fire inside the webview.
    keymap.of([{key:'Mod-b',run:toggleStrong}]),
    EditorView.lineWrapping,live,EditorView.updateListener.of(u=>{
     if(u.docChanged&&!external)flush();
     if(u.docChanged||u.selectionSet){
      clearTimeout(prewarmTimer);
      prewarmTimer=window.setTimeout(()=>prewarmDiagram(u.view),250);
     }
    })
   ]})});
 }
 external=false;
});
const css=document.createElement('style');css.textContent=`
.markdown-image{display:inline-block;max-width:100%;vertical-align:middle;cursor:pointer;line-height:0}.markdown-image img{display:block;max-width:100%;height:auto}.image-unavailable{line-height:1.65;color:#bf616a;background:#eceff4;padding:8px 12px;border-radius:4px;box-sizing:border-box;overflow-wrap:anywhere}
.hljs-keyword,.hljs-selector-tag,.hljs-literal{color:#b48ead}
.hljs-string,.hljs-regexp,.hljs-addition{color:#a3be8c}
.hljs-number,.hljs-symbol,.hljs-bullet{color:#d08770}
.hljs-title,.hljs-section{color:#81a1c1}
.hljs-type,.hljs-built_in,.hljs-attr,.hljs-attribute{color:#8fbcbb}
.hljs-comment,.hljs-quote{color:#7b879b;font-style:italic}
.hljs-meta,.hljs-deletion{color:#bf616a}
.hljs-subst,.hljs-params{color:#434c5e}
.rendered-block{overflow:auto;background:#eceff4;border-radius:6px;padding:24px 12px}.rendered-block button{float:right;border:1px solid #d8dee9;border-radius:4px;background:white;color:#434c5e;cursor:pointer;padding:4px 8px}.code-source{font-family:monospace;font-size:0.9em}.code-fence{color:#81a1c1}.rendered-block table{border-collapse:collapse;table-layout:fixed;width:100%;margin-top:6px;background:white}.rendered-block th,.rendered-block td{border:1px solid #d8dee9;padding:8px 12px;white-space:normal;overflow-wrap:anywhere}.rendered-block th{background:#e5e9f0}.rendered-block tr:nth-child(even){background:#f6f8fa}a{color:#d08770;cursor:pointer;text-decoration:underline}
body{color-scheme:light;margin:0;background:#ffffff;color:#434c5e;font-family:var(--rmd-font-family,system-ui,sans-serif);font-size:var(--rmd-font-size,18px);line-height:1.5} .cm-editor{min-height:100vh}.cm-editor.cm-focused{outline:none}.cm-scroller{font-family:inherit!important}/* The id raises specificity above the base theme, whose "&light .cm-gutters"
   rule (background strip, gray border, default color) would otherwise win. */
#editor .cm-gutters{background:transparent;border-right:none;color:#9aa0aa;padding:0 8px 0 6px}.cm-content{box-sizing:border-box;min-width:0;width:100%;padding:40px 24px 180px!important;caret-color:#434c5e}.cm-line{padding:0}.cm-selectionBackground,::selection{background:rgba(191,97,106,0.75)!important}.cm-cursor{border-left-color:#434c5e!important}
.h1{font-size:1.5em;color:#bf616a}.h2{font-size:1.4em;color:#ebcb8b}.h3{font-size:1.3em;color:#a3be8c}.h4{font-size:1.2em;color:#b48ead}.h5{font-size:1.1em;color:#8fbcbb}.h6{font-size:1em;color:#81a1c1}/* Heading spacing uses line-height, not padding-top: padding grows the line
   box downward only, so the text sinks below its gutter line number. A taller
   line-height centers both text and number, keeping them on one row. */
.h1,.h2,.h3,.h4,.h5,.h6{font-weight:650;line-height:2!important}.strong{font-weight:700;color:#a3be8c}.em{font-style:italic;color:#a3be8c}.code{background:#eceff4;color:#88c0d0;font-family:monospace}.link{color:#d08770}.quote{color:#434c5e;border-left:3px solid #88c0d0;padding-left:12px;-webkit-box-decoration-break:clone;box-decoration-break:clone}.strike{text-decoration:line-through}/* The hidden source leaves the line empty, so its own box height centers
   the rule between the surrounding paragraphs. */
.markdown-hr{padding:10px 0!important;border-bottom:2px solid #d8dee9}/* Block widgets must carry their spacing as padding, not margin: CodeMirror
   measures widget boxes with getBoundingClientRect, which ignores margins and
   would shift every click below the widget to lower lines. */
.diagram{cursor:pointer;text-align:center;padding:36px 24px;background:#eceff4;border-radius:8px}.diagram svg,.diagram img{max-width:100%;height:auto}
/* Search widget: floats over the content like the regular editor's find bar.
   The workbench UI font is set explicitly so editor.fontFamily does not leak in. */
.cm-panels.cm-panels-top{position:fixed;top:10px;right:22px;left:auto;z-index:30;background:#ffffff;border:1px solid #d8dee9;border-radius:6px;box-shadow:0 6px 24px rgba(46,52,64,.16);padding:6px 8px;color:#434c5e;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Ubuntu','Droid Sans','Helvetica Neue',Arial,sans-serif;font-size:13px}
.rmd-search{display:flex;flex-direction:column;gap:6px}
.rmd-search-row{display:flex;align-items:center;gap:4px}
.rmd-inputwrap{display:flex;align-items:center;border:1px solid #d8dee9;border-radius:4px;background:#ffffff;padding:0 2px;height:26px}
.rmd-inputwrap:focus-within{border-color:#88c0d0}
.rmd-inputwrap:has(.rmd-invalid){border-color:#bf616a}
.rmd-input{font:inherit;font-size:13px;width:130px;padding:0 4px;border:0;outline:none;background:transparent;color:#434c5e}
.rmd-replace{gap:6px}
.rmd-replace .rmd-btn{padding:4px 6px}
.rmd-btn{font:inherit;font-size:13px;line-height:1;border:0;border-radius:4px;background:transparent;color:#4c566a;padding:4px 5px;cursor:pointer}
.rmd-btn:hover{background:#e5e9f0;color:#434c5e}
.rmd-toggle{font-size:12px;padding:3px 4px;border-radius:3px}.rmd-toggle.on{background:#88c0d0;color:#ffffff}
.rmd-expand{min-width:22px;padding:4px 2px}
.rmd-count{margin:0 6px;color:#4c566a;font-size:12px;white-space:nowrap}
.rmd-count.no-match{color:#bf616a}
.cm-searchMatch{background:rgba(235,203,139,.45)}
.cm-searchMatch-selected{background:rgba(235,203,139,.8)}
.cm-selectionMatch{background:rgba(136,192,208,.3)}
/* TODO highlight, ported from the obsidian-todo plugin. */
.todo-paragraph-highlight{background-color:var(--todo-paragraph-bg,#ffbd2a);color:var(--todo-paragraph-fg,#ffffff)}
${todoRules.map(r=>`.todo-rule-${r.id}{--todo-paragraph-bg:${r.bg};--todo-paragraph-fg:${r.fg}}`).join('')}
/* Markdown span colors inside a highlighted band inherit the band color. */
.cm-line.todo-paragraph-highlight span{color:inherit}
.cm-line .todo-paragraph-inline{color:var(--todo-paragraph-fg)!important;border-radius:4px;padding:0 .15em;-webkit-box-decoration-break:clone;box-decoration-break:clone}
.cm-line.todo-paragraph-highlight.todo-paragraph-start{border-radius:6px 6px 0 0}
.cm-line.todo-paragraph-highlight.todo-paragraph-end{border-radius:0 0 6px 6px}
.cm-line.todo-paragraph-highlight.todo-paragraph-start.todo-paragraph-end{border-radius:6px}
/* YAML frontmatter: a faint card tint marks the block extent, the --- delimiters
   keep their own blue like code fences, keys read as keywords. */
/* Translucent so the selection layer (z-index -1, under the content) shows through; over white this still equals #f0f4f8. */
.frontmatter-line{background:rgba(235,240,246,0.75)}
.cm-line.frontmatter-line.frontmatter-start{border-radius:6px 6px 0 0}
.cm-line.frontmatter-line.frontmatter-end{border-radius:0 0 6px 6px}
.cm-line.frontmatter-line.frontmatter-start.frontmatter-end{border-radius:6px}
.frontmatter-delimiter{color:#81a1c1;font-weight:600}
.frontmatter-key{color:#b48ead}
/* Inline table editor: a floating structure toolbar shows itself on hover or
   while the table is being edited; the active cell gets a focus ring. */
.table-block{position:relative}
.table-toolbar{position:absolute;top:6px;left:12px;z-index:5;display:flex;gap:2px;background:rgba(255,255,255,.92);border:1px solid #d8dee9;border-radius:4px;padding:2px;opacity:0;transition:opacity .12s}
.table-block:hover .table-toolbar,.table-block:focus-within .table-toolbar{opacity:1}
.table-toolbar button{float:none;font:inherit;font-size:12px;line-height:1;padding:4px 7px;border:1px solid transparent;background:transparent;color:#4c566a;cursor:pointer;border-radius:3px}
.table-toolbar button:hover{background:#e5e9f0;color:#434c5e}
.table-toolbar button:disabled{opacity:.4;cursor:default;background:transparent}
.table-cell.table-active{outline:2px solid #88c0d0;outline-offset:-2px;background:#ffffff;cursor:text}
`;document.head.append(css);api.postMessage({type:'ready'});
// Watchdog for freezes: a repaint gap larger than a few frames means the page
// was blocked (layout, parsing, widget rebuilds) and the user felt a lag.
let lastFrame=performance.now();
const tick=()=>{const now=performance.now(),gap=now-lastFrame;lastFrame=now;if(gap>200)log(`кадр не рисовался ${Math.round(gap)} мс — интерфейс подвисал`);requestAnimationFrame(tick);};
requestAnimationFrame(tick);
