import {test,expect} from '@playwright/test';
import {openEditor} from './harness.mjs';

test('Ctrl+Shift+ArrowDown plants cursors below, typing edits every line, Escape folds back',async({page})=>{
 await openEditor(page,'alpha\nbeta\ngamma\ndelta');
 await page.evaluate(()=>{const view=window.editorView();view.dispatch({selection:{anchor:2}});view.focus();});
 await page.keyboard.press('Control+Shift+ArrowDown');
 expect(await page.evaluate(()=>window.editorView().state.selection.ranges.length)).toBe(2);
 await page.keyboard.press('Control+Shift+ArrowDown');
 expect(await page.evaluate(()=>window.editorView().state.selection.ranges.length)).toBe(3);
 // The cursor layer paints one caret per cursor: the browser can't show
 // several native carets in a contenteditable, drawSelection does.
 await expect(page.locator('.cm-cursor')).toHaveCount(3);
 await page.keyboard.type('X');
 // Added cursors keep their visual column, which lands on a different
 // character index per line; each of the first three lines gets one X.
 const lines=(await page.evaluate(()=>window.previewState().text)).split('\n');
 expect(lines).toHaveLength(4);
 expect(lines[0]).toBe('alXpha');
 expect(lines[1].replace('X','')).toBe('beta');
 expect(lines[2].replace('X','')).toBe('gamma');
 expect(lines[3]).toBe('delta');
 await page.keyboard.press('Escape');
 expect(await page.evaluate(()=>window.editorView().state.selection.ranges.length)).toBe(1);
});

test('arrow movement through a code block keeps every cursor',async({page})=>{
 const text='first\n\n~~~js\nalpha\nbeta\n~~~\n\nlast';
 await openEditor(page,text);
 await page.evaluate(()=>{const view=window.editorView();view.dispatch({selection:{anchor:1}});view.focus();});
 await page.keyboard.press('Control+Shift+ArrowDown');
 expect(await page.evaluate(()=>window.editorView().state.selection.ranges.length)).toBe(2);
 await page.keyboard.press('ArrowDown');
 const state=()=>page.evaluate(()=>{
  const view=window.editorView(),s=view.state.selection;
  return {ranges:s.ranges.length,head:s.main.head,line:view.state.doc.lineAt(s.main.head).text};
 });
 expect(await state()).toEqual({ranges:2,head:7,line:'~~~js'});
 // The custom code-block navigation must carry every range over the widget
 // lines instead of dispatching a single-range selection.
 await page.keyboard.press('ArrowDown');
 expect(await state()).toEqual({ranges:2,head:13,line:'alpha'});
});

test('Alt+click plants a cursor and typing edits both lines',async({page})=>{
 await openEditor(page,'one\ntwo\nthree');
 await page.locator('.cm-line').filter({hasText:/^one$/}).click();
 const two=await page.locator('.cm-line').filter({hasText:/^two$/}).boundingBox();
 // page.mouse has no modifier option of its own: hold Alt on the keyboard so
 // the mousedown carries altKey.
 await page.keyboard.down('Alt');
 await page.mouse.click(two.x+two.width-4,two.y+two.height/2);
 await page.keyboard.up('Alt');
 expect(await page.evaluate(()=>window.editorView().state.selection.ranges.length)).toBe(2);
 await page.keyboard.type('!');
 expect(await page.evaluate(()=>window.previewState().text)).toBe('one!\ntwo!\nthree');
 await page.keyboard.press('Escape');
 expect(await page.evaluate(()=>window.editorView().state.selection.ranges.length)).toBe(1);
});

test('Alt+drag selects a column: one aligned range per line',async({page})=>{
 await openEditor(page,'alpha\nbeta\ngamma');
 await page.locator('.cm-line').filter({hasText:/^gamma$/}).click();
 const first=await page.locator('.cm-line').filter({hasText:/^alpha$/}).boundingBox();
 await page.keyboard.down('Alt');
 await page.mouse.move(first.x+12,first.y+first.height/2);
 await page.mouse.down();
 // Drag into the middle of the third line, not onto the line boundary.
 await page.mouse.move(first.x+26,first.y+2.5*first.height,{steps:6});
 await page.mouse.up();
 await page.keyboard.up('Alt');
 const marks=await page.evaluate(()=>{
  const view=window.editorView();
  return view.state.selection.ranges.filter(r=>!r.empty).map(r=>{
   const line=view.state.doc.lineAt(r.from);
   return {column:r.from-line.from,width:r.to-r.from};
  });
 });
 // Every line of the rectangle holds a range over the same character column.
 expect(marks.length).toBe(3);
 expect(marks[0].width).toBeGreaterThan(0);
 for(const mark of marks)expect(mark).toEqual(marks[0]);
 await expect(page.locator('.cm-selectionBackground')).toHaveCount(3);
 await page.keyboard.press('Escape');
 expect(await page.evaluate(()=>window.editorView().state.selection.ranges.length)).toBe(1);
});
