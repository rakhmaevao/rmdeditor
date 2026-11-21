import {test,expect} from '@playwright/test';
import {openEditor} from './harness.mjs';

// The host answers a clipboard request the way the real extension does; the
// text it returns is steerable per test via window.__clip.
const respond=`(message,reply)=>{if(message.type==='readClipboard')reply({type:'clipboard',requestId:message.requestId,text:window.__clip??'ИЗ БУФЕРА'});}`;

async function open(page,text){
 await openEditor(page,text,{},respond);
 await expect.poll(()=>page.evaluate(()=>window.previewState().parsed)).toBe(text.length);
}
// A synthetic keydown is exactly what a dictation tool's Ctrl+V looks like to
// the page when the browser refuses to turn it into a native paste: the event
// arrives with isTrusted=false and no paste event ever follows.
const pressCtrlV=page=>page.evaluate(()=>{
 const target=document.activeElement||document.body;
 target.dispatchEvent(new KeyboardEvent('keydown',{key:'v',code:'KeyV',ctrlKey:true,bubbles:true,cancelable:true}));
});
const dispatchPaste=(page,text)=>page.evaluate(text=>{
 const dt=new DataTransfer();
 if(text)dt.setData('text/plain',text);
 const target=document.activeElement||window.editorView().contentDOM;
 target.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));
},text);
const clipboardRequests=page=>page.evaluate(()=>window.messages.filter(m=>m.type==='readClipboard').length);

test('без native paste текст берётся у хоста и вставляется по курсору',async({page})=>{
 await open(page,'Hello world');
 await page.evaluate(()=>{const view=window.editorView();view.dispatch({selection:{anchor:5}});view.focus();});
 await pressCtrlV(page);
 await expect.poll(()=>page.evaluate(()=>window.editorView().state.doc.toString())).toBe('HelloИЗ БУФЕРА world');
 expect(await clipboardRequests(page)).toBe(1);
});

test('native paste без keydown работает и хост не запрашивается',async({page})=>{
 await open(page,'Hello world');
 await page.evaluate(()=>{const view=window.editorView();view.dispatch({selection:{anchor:5}});view.focus();});
 await dispatchPaste(page,'НАТИВ');
 await page.waitForTimeout(450);
 expect(await page.evaluate(()=>window.editorView().state.doc.toString())).toBe('HelloНАТИВ world');
 expect(await clipboardRequests(page)).toBe(0);
});

test('native paste с тем же текстом после фолбэка не дублирует вставку',async({page})=>{
 await open(page,'Hello world');
 await page.evaluate(()=>{window.__clip='НАТИВ';const view=window.editorView();view.dispatch({selection:{anchor:5}});view.focus();});
 await pressCtrlV(page);
 await dispatchPaste(page,'НАТИВ');
 await page.waitForTimeout(450);
 expect(await page.evaluate(()=>window.editorView().state.doc.toString())).toBe('HelloНАТИВ world');
});

test('поздний native paste с чужим текстом (буфер уже восстановлен) подавляется',async({page})=>{
 // Сценарий Handy: фолбэк успел вставить продиктованный текст, а relay
 // прочитал буфер уже ПОСЛЕ возврата старого содержимого и пытается
 // вставить его следом.
 await open(page,'Hello world');
 await page.evaluate(()=>{const view=window.editorView();view.dispatch({selection:{anchor:5}});view.focus();});
 await pressCtrlV(page);
 await expect.poll(()=>page.evaluate(()=>window.editorView().state.doc.toString())).toBe('HelloИЗ БУФЕРА world');
 await dispatchPaste(page,'СТАРЫЙ ТЕКСТ');
 await page.waitForTimeout(300);
 expect(await page.evaluate(()=>window.editorView().state.doc.toString())).toBe('HelloИЗ БУФЕРА world');
});

test('native paste с пустыми данными уходит в фолбэк к хосту',async({page})=>{
 await open(page,'Hello world');
 await page.evaluate(()=>{const view=window.editorView();view.dispatch({selection:{anchor:5}});view.focus();});
 await pressCtrlV(page);
 await dispatchPaste(page,'');
 await expect.poll(()=>page.evaluate(()=>window.editorView().state.doc.toString())).toBe('HelloИЗ БУФЕРА world');
 expect(await clipboardRequests(page)).toBe(1);
});

test('поздний native paste с тем же текстом не дублирует вставку',async({page})=>{
 await open(page,'Hello world');
 await page.evaluate(()=>{const view=window.editorView();view.dispatch({selection:{anchor:5}});view.focus();});
 await pressCtrlV(page);
 await expect.poll(()=>page.evaluate(()=>window.editorView().state.doc.toString())).toBe('HelloИЗ БУФЕРА world');
 await dispatchPaste(page,'ИЗ БУФЕРА');
 await page.waitForTimeout(300);
 expect(await page.evaluate(()=>window.editorView().state.doc.toString())).toBe('HelloИЗ БУФЕРА world');
});

test('после preventDefault от pre-script VS Code фолбэк всё равно срабатывает',async({page})=>{
 await open(page,'Hello world');
 await page.evaluate(()=>{
  const view=window.editorView();view.dispatch({selection:{anchor:5}});view.focus();
  // So the webview pre-script looks like: the key is announced but the
  // default action is already taken, and no paste ever follows.
  const event=new KeyboardEvent('keydown',{key:'v',code:'Escape',ctrlKey:true,bubbles:true,cancelable:true});
  event.preventDefault();
  document.activeElement.dispatchEvent(event);
 });
 await expect.poll(()=>page.evaluate(()=>window.editorView().state.doc.toString())).toBe('HelloИЗ БУФЕРА world');
 expect(await clipboardRequests(page)).toBe(1);
});

test('вставка из палитры команд (сообщение с requestId -1)',async({page})=>{
 await open(page,'Hello world');
 await page.evaluate(()=>{const view=window.editorView();view.dispatch({selection:{anchor:5}});});
 await page.evaluate(()=>window.postMessage({type:'clipboard',requestId:-1,text:'ИЗ КОМАНДЫ'},'*'));
 await expect.poll(()=>page.evaluate(()=>window.editorView().state.doc.toString())).toBe('HelloИЗ КОМАНДЫ world');
});

test('фолбэк вставляет в редактируемую ячейку таблицы',async({page})=>{
 const table='| A | B |\n| --- | --- |\n| a1 | b1 |\n';
 await open(page,`Intro\n\n${table}`);
 const cell=page.locator('.rendered-block td').first();
 await cell.click();
 await page.keyboard.press('End');
 await pressCtrlV(page);
 await expect.poll(()=>page.evaluate(()=>window.editorView().state.doc.toString())).toContain('| a1ИЗ БУФЕРА | b1 |');
 await page.keyboard.press('Escape');
});
