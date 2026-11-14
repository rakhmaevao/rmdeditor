import {test,expect} from '@playwright/test';
import {openEditor} from './harness.mjs';

// The fake host encodes nothing: it answers every render request with a tiny
// data-URI picture, mimicking a PlantUML server response from extension.ts.
// Tests never override the reply after the editor exists — the widget asks as
// soon as it mounts — so the answer is chosen inside the responder itself:
// window.plantumlSvg, when defined, replaces the good picture ('' = failure).
const respond=(message,reply)=>{
 if(message.type!=='renderPlantuml')return;
 // A code line starting with `'fail` acts as the failure sentinel: the fake
 // server answers nothing renderable for it (a PlantUML comment).
 const good='PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIxMCI+PHJlY3Qgd2lkdGg9IjIwIiBoZWlnaHQ9IjEwIiBmaWxsPSIjODhjMGQwIi8+PC9zdmc+';
 const svg=message.code.startsWith("'fail")?'':good;
 reply({type:'plantuml',code:message.code,uri:svg?`data:image/svg+xml;base64,${svg}`:''});
};
const tinySvg=`data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIxMCI+PHJlY3Qgd2lkdGg9IjIwIiBoZWlnaHQ9IjEwIiBmaWxsPSIjODhjMGQwIi8+PC9zdmc+`;
const doc='Before.\n\n```plantuml\nAlice -> Bob: hello\n```\n\nAfter.\n';

async function plantumlMessages(page){
 return page.evaluate(()=>window.messages.filter(m=>m.type==='renderPlantuml').map(m=>m.code));
}

test('plantuml block renders into a diagram widget via the host',async({page})=>{
 await openEditor(page,doc,{},respond);
 await expect.poll(()=>page.evaluate(()=>window.previewState().decorations.some(d=>d.diagram))).toBe(true);
 const codes=await plantumlMessages(page);
 expect(codes).toEqual(['Alice -> Bob: hello']);
 await expect(page.locator('.diagram img')).toHaveCount(1);
 expect(await page.evaluate(()=>document.querySelector('.diagram img').src)).toBe(tinySvg);
 // No source lines of the block peek through the widget.
 expect(await page.evaluate(()=>window.previewState().text)).toBe(doc);
});

test('cursor inside the block keeps the source editable, leaving renders the prewarmed picture',async({page})=>{
 await openEditor(page,doc,{},respond);
 await page.evaluate(()=>{
  const view=window.editorView();
  view.dispatch({selection:{anchor:view.state.doc.toString().indexOf('Alice ->')}});
 });
 await expect.poll(()=>page.evaluate(()=>window.previewState().decorations.some(d=>d.diagram))).toBe(false);
 await expect(page.locator('.diagram')).toHaveCount(0);
 // The prewarm fires while the cursor sits inside the block.
 await expect.poll(plantumlMessages.bind(null,page)).toContain('Alice -> Bob: hello');
 await page.evaluate(()=>{
  const view=window.editorView();
  view.dispatch({selection:{anchor:0}});
 });
 await expect.poll(()=>page.evaluate(()=>window.previewState().decorations.some(d=>d.diagram))).toBe(true);
 await expect(page.locator('.diagram img')).toHaveCount(1);
 // A widget re-created from the same code must not ask the host again.
 const count=await page.evaluate(()=>window.messages.filter(m=>m.type==='renderPlantuml').length);
 expect(count).toBe(1);
});

test('a failed render shows an error placeholder and stays editable on click',async({page})=>{
 await openEditor(page,"Before.\n\n```plantuml\n'fail\nAlice -> Bob\n```\n\nAfter.\n",{},respond);
 await expect(page.locator('.diagram')).toContainText('Ошибка PlantUML');
 await page.locator('.diagram').click();
 await expect.poll(()=>page.evaluate(()=>window.previewState().selection)).toBeGreaterThan(0);
 expect(await page.evaluate(()=>window.previewState().decorations.some(d=>d.diagram))).toBe(false);
});
