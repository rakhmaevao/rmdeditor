import {test,expect} from '@playwright/test';
import {openEditor} from './harness.mjs';

test('wiki links render as clickable targets and post their note name on click',async({page})=>{
 const text='# Doc\n\n[[L2PT Введение в H3]]\n\n[[Экспозиция Малахии|подпись]]\n\n[[Note#Введение]]\n\nAfter';
 await openEditor(page,text);
 const links=page.locator('a');
 await expect(links).toHaveCount(3);
 await expect(links.nth(0)).toHaveText('L2PT Введение в H3');
 await expect(links.nth(1)).toHaveText('подпись');
 await expect(links.nth(2)).toHaveText('Note#Введение');
 await links.nth(1).click();
 await expect.poll(()=>page.evaluate(()=>window.messages.find(m=>m.type==='openWiki'))).toEqual({type:'openWiki',target:'Экспозиция Малахии'});
 await links.nth(0).click();
 await links.nth(2).click();
 await expect.poll(()=>page.evaluate(()=>window.messages.filter(m=>m.type==='openWiki').map(m=>m.target))).toEqual(['Экспозиция Малахии','L2PT Введение в H3','Note#Введение']);
 expect(await page.evaluate(()=>window.previewState().text)).toBe(text);
});

test('the active line keeps wiki source visible and styled as a link',async({page})=>{
 const text='Intro\n\n[[L2PT Введение в H3]]\n\nAfter';
 await openEditor(page,text);
 await page.evaluate(()=>{const view=window.editorView();view.dispatch({selection:{anchor:view.state.doc.toString().indexOf('L2PT')}});view.focus();});
 const line=page.locator('.cm-line').filter({hasText:'L2PT'});
 await expect(line).toHaveText('[[L2PT Введение в H3]]');
 // The markdown parser wraps the inner `[…]` in its own Link node, so two
 // nested .link spans appear; the outer one covers the full wiki syntax.
 await expect(line.locator('.link').first()).toHaveText('[[L2PT Введение в H3]]');
 await expect(page.locator('a')).toHaveCount(0);
 expect(await page.evaluate(()=>window.previewState().text)).toBe(text);
});

test('wiki syntax stays literal in code, embeds and rendered tables',async({page})=>{
 const text='# Doc\n\nA `[[Code]]` b\n\n![[fig.png]]\n\n~~~txt\n[[In code]]\n~~~\n\n| A |\n| - |\n| [[Cell]] |\n\n[[Real]]';
 await openEditor(page,text);
 await expect(page.locator('a')).toHaveCount(1);
 await expect(page.locator('a')).toHaveText('Real');
 await expect(page.locator('.rendered-block table')).toContainText('[[Cell]]');
 expect(await page.evaluate(()=>window.previewState().text)).toBe(text);
});
