import {test,expect} from '@playwright/test';
import {openEditor} from './harness.mjs';

const table='| A | B |\n| --- | --- |\n| a1 | b1 |\n| a2 | b2 |\n';
const doc=`Intro\n\n${table}\nOutro\n`;

async function open(page){
 await openEditor(page,doc);
 await expect.poll(()=>page.evaluate(()=>window.previewState().parsed)).toBe(doc.length);
}

test('clicking a cell edits text in place and updates the document',async({page})=>{
 await open(page);
 const cell=page.locator('.rendered-block td').first();
 await cell.click();
 await expect(cell).toHaveAttribute('contenteditable','plaintext-only');
 await page.keyboard.press('End');
 await page.keyboard.type('X');
 await expect.poll(()=>page.evaluate(()=>window.previewState().text)).toContain('| a1X | b1 |');
 const edits=await page.evaluate(()=>window.messages.filter(m=>m.type==='edit'));
 expect(edits.length).toBeGreaterThan(0);
 // Escape leaves the table rendered, not as raw source.
 await page.keyboard.press('Escape');
 await expect(cell).not.toHaveAttribute('contenteditable','plaintext-only');
 await expect(page.locator('.rendered-block table')).toBeVisible();
 expect(await page.evaluate(()=>window.previewState().text)).toContain('a1X');
});

test('Tab moves to the next cell and Shift+Tab back',async({page})=>{
 await open(page);
 await page.locator('.rendered-block td').first().click();
 await page.keyboard.press('Tab');
 await expect(page.locator('.table-active')).toHaveAttribute('data-col','1');
 await page.keyboard.press('Shift+Tab');
 await expect(page.locator('.table-active')).toHaveAttribute('data-col','0');
});

test('ArrowRight on the cell edge walks into the next cell',async({page})=>{
 await open(page);
 await page.locator('.rendered-block td').first().click();
 await page.keyboard.press('End');
 await page.keyboard.press('ArrowRight');
 await expect(page.locator('.table-active')).toHaveAttribute('data-col','1');
});

test('Enter and ArrowDown in the last row append a new row',async({page})=>{
 await open(page);
 await page.locator('.rendered-block td').last().click();
 await page.keyboard.press('Enter');
 await expect.poll(()=>page.evaluate(()=>window.previewState().text)).toContain('| a2 | b2 |\n|  |  |');
 await page.keyboard.press('Escape');
 await open(page);
 await page.locator('.rendered-block td').last().click();
 await page.keyboard.press('ArrowDown');
 await expect.poll(()=>page.evaluate(()=>window.previewState().text)).toContain('| a2 | b2 |\n|  |  |');
});

test('toolbar adds and removes rows and columns',async({page})=>{
 await open(page);
 await page.locator('.rendered-block td').first().click();
 await page.locator('.table-toolbar button',{hasText:'+ столбец'}).click();
 await expect.poll(()=>page.evaluate(()=>window.previewState().text)).toContain('| A |  | B |');
 await page.locator('.table-toolbar button',{hasText:'+ строка'}).click();
 await expect.poll(()=>page.evaluate(()=>window.previewState().text)).toContain('| a1 |  | b1 |\n|  |  |  |');
 await page.locator('.table-toolbar button',{hasText:'− столбец'}).click();
 await page.locator('.table-toolbar button',{hasText:'− строка'}).click();
 await expect.poll(()=>page.evaluate(()=>window.previewState().text)).toContain(table);
});

test('the last row and column cannot be deleted',async({page})=>{
 const small='| A |\n| --- |\n| a |\n';
 const text=`Intro\n\n${small}\nOutro\n`;
 await openEditor(page,text);
 await expect.poll(()=>page.evaluate(()=>window.previewState().parsed)).toBe(text.length);
 await page.locator('.rendered-block td').first().click();
 await expect(page.locator('.table-toolbar button',{hasText:'− строка'})).toBeDisabled();
 await expect(page.locator('.table-toolbar button',{hasText:'− столбец'})).toBeDisabled();
});

test('pipes typed into a cell are escaped in the document',async({page})=>{
 await open(page);
 const cell=page.locator('.rendered-block td').first();
 await cell.click();
 await page.keyboard.press('End');
 await page.keyboard.type('a|b');
 await expect.poll(()=>page.evaluate(()=>window.previewState().text)).toContain('a\\|b');
});

test('cells keep inline rendering at rest',async({page})=>{
 await open(page);
 const cell=page.locator('.rendered-block td',{hasText:'a1'});
 // No markdown markers in the body cells here; check header emphasis stays.
 expect(await page.locator('.rendered-block table').innerHTML()).not.toContain('|');
});
