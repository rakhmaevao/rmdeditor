import {test,expect} from '@playwright/test';
import {openEditor} from './harness.mjs';

test('table cells render inline emphasis: bold, italic, code and strikethrough',async({page})=>{
 const text='| A | B |\n| - | - |\n| **bold** | *italic* |\n| `code` | ~~strike~~ |\n';
 await openEditor(page,text);
 // The opening cursor sits on the table's first line, so move it away.
 await page.evaluate(()=>window.editorView().dispatch({selection:{anchor:window.editorView().state.doc.length}}));
 await expect.poll(()=>page.evaluate(()=>window.previewState().parsed)).toBe(text.length);
 const table=page.locator('.rendered-block table');
 await expect(table).toBeVisible();
 await expect(table.locator('td strong')).toHaveText('bold');
 await expect(table.locator('td em')).toHaveText('italic');
 await expect(table.locator('td code')).toHaveText('code');
 await expect(table.locator('td del')).toHaveText('strike');
 expect(await page.evaluate(()=>window.previewState().text)).toBe(text);
 expect(await page.evaluate(()=>window.messages.filter(m=>m.type==='edit'))).toEqual([]);
});
