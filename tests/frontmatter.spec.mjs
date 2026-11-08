import {test,expect} from '@playwright/test';
import {openEditor} from './harness.mjs';

test('frontmatter renders as a tinted block with visible delimiters and colored keys',async({page})=>{
 const text='---\ntitle: Test\nlist:\n  - a\n---\n\n# Head\n';
 await openEditor(page,text);
 await expect.poll(()=>page.evaluate(()=>window.previewState().parsed)).toBe(text.length);
 const delimiters=page.locator('.frontmatter-delimiter');
 await expect(delimiters).toHaveCount(2);
 await expect(delimiters).toHaveText(['---','---']);
 // `title` and `list` are keys, the bare list item `- a` is not.
 await expect(page.locator('.frontmatter-key')).toHaveText(['title','list']);
 await expect(page.locator('.cm-line.frontmatter-line')).toHaveCount(5);
 const tint=await page.locator('.cm-line.frontmatter-line').first().evaluate(el=>getComputedStyle(el).backgroundColor);
 expect(tint).not.toBe('rgba(0, 0, 0, 0)');
 expect(await page.evaluate(()=>window.previewState().text)).toBe(text);
 expect(await page.evaluate(()=>window.messages.filter(m=>m.type==='edit'))).toEqual([]);
});

test('a closing delimiter after a paragraph line is not swallowed as a setext underline',async({page})=>{
 const text='---\ntitle: Проверка\n---\n\nBody\n';
 await openEditor(page,text);
 await expect.poll(()=>page.evaluate(()=>window.previewState().parsed)).toBe(text.length);
 await expect(page.locator('.frontmatter-delimiter')).toHaveCount(2);
 await expect(page.locator('.cm-line').nth(2)).toHaveText('---');
 expect(await page.evaluate(()=>window.previewState().text)).toBe(text);
});

test('URLs inside frontmatter stay plain text and a block without a closer spans the document',async({page})=>{
 const text='---\nurl: https://example.com\nnote: открыто';
 await openEditor(page,text);
 await expect.poll(()=>page.evaluate(()=>window.previewState().parsed)).toBe(text.length);
 await expect(page.locator('a')).toHaveCount(0);
 await expect(page.locator('.frontmatter-key')).toHaveText(['url','note']);
 await expect(page.locator('.cm-line.frontmatter-line')).toHaveCount(3);
 // Without a closer there is no bottom delimiter to round off the band.
 await expect(page.locator('.frontmatter-delimiter')).toHaveCount(1);
 expect(await page.evaluate(()=>window.previewState().text)).toBe(text);
});

test('markdown decoration stays out of frontmatter but applies after it',async({page})=>{
 const text='---\nkey: *not italic* [wiki]\n---\n\n*italic* [[Note]]\n';
 await openEditor(page,text);
 await expect.poll(()=>page.evaluate(()=>window.previewState().parsed)).toBe(text.length);
 // Inside the block even emphasis marks and wiki syntax remain literal text.
 await expect(page.locator('.frontmatter-line .em')).toHaveCount(0);
 await expect(page.locator('.frontmatter-line a')).toHaveCount(0);
 await expect(page.locator('.cm-line').nth(2)).toHaveText('---');
 // After the block both render as usual.
 await expect(page.locator('.em')).toHaveCount(1);
 await expect(page.locator('a')).toHaveCount(1);
 expect(await page.evaluate(()=>window.previewState().text)).toBe(text);
});
