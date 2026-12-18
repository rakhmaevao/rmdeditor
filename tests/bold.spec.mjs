import {test,expect} from '@playwright/test';
import {openEditor} from './harness.mjs';

const text=page=>page.evaluate(()=>window.previewState().text);
const selection=page=>page.evaluate(()=>{const r=window.editorView().state.selection.main;return{from:r.from,to:r.to};});

test('Ctrl+B обрамляет выделение звездочками и снимает их повторным нажатием',async({page})=>{
 await openEditor(page,'просто текст');
 await page.evaluate(()=>{const view=window.editorView();view.dispatch({selection:{anchor:0,head:6}});view.focus();});
 await page.keyboard.press('Control+b');
 expect(await text(page)).toBe('**просто** текст');
 // The selection keeps covering the word, inside the stars.
 expect(await selection(page)).toEqual({from:2,to:8});
 // The parser sees the result as bold (the stars stay visible while the
 // cursor is on the line and hide once it leaves).
 await expect(page.locator('.cm-line .strong')).toHaveText('**просто**');
 await page.keyboard.press('Control+b');
 expect(await text(page)).toBe('просто текст');
});

test('Ctrl+B оставляет пробелы за звездочками',async({page})=>{
 await openEditor(page,'один два три');
 await page.evaluate(()=>{const view=window.editorView();view.dispatch({selection:{anchor:0,head:9}});view.focus();});
 await page.keyboard.press('Control+b');
 expect(await text(page)).toBe('**один два** три');
});

test('Ctrl+B на пустом курсоре вставляет пустую пару',async({page})=>{
 await openEditor(page,'слово');
 await page.evaluate(()=>{const view=window.editorView();view.dispatch({selection:{anchor:3}});view.focus();});
 await page.keyboard.press('Control+b');
 await page.keyboard.type('жир');
 expect(await text(page)).toBe('сло**жир**во');
});

test('Ctrl+B на выделении вместе со звездочками снимает их',async({page})=>{
 await openEditor(page,'**жирный** хвост');
 await page.evaluate(()=>{const view=window.editorView();view.dispatch({selection:{anchor:0,head:10}});view.focus();});
 await page.keyboard.press('Control+b');
 expect(await text(page)).toBe('жирный хвост');
});
