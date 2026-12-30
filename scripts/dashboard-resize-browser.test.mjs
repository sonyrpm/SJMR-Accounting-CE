import assert from "node:assert/strict";
import { BROWSER_SKIP } from "./browser-available.mjs";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { rolldown } from "rolldown";
import { chromium } from "playwright";

const root = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
test("drag dashboard card and columns, persist, auto-fit and narrow again", { skip: BROWSER_SKIP }, async () => {
  const entry = `
    import React from "react";
    import {createRoot} from "react-dom/client";
    import {DashboardFrame,DashboardTable} from "./src/components/dashboard-frame.tsx";
    const root=createRoot(document.querySelector("main"));
    window.mount=(locked=false)=>root.render(<DashboardFrame title="Recent invoices" className="sample" storageKey="sample" columns locked={locked} ownWidth={false}>
      <DashboardTable headings={["Document","Customer","Total"]}><tr><td>INV-123</td><td>Sample trading company</td><td>250.00</td></tr></DashboardTable>
    </DashboardFrame>);window.mount();
    window.flow=()=>root.render(["md:col-span-6","lg:col-span-3","lg:col-span-3"].map((cls,i)=>
      <DashboardFrame key={i} title={"Card "+i} storageKey={"flow"+i} className={cls} locked={false} ownWidth={false}>
        <p>Card {i}</p>
      </DashboardFrame>));
  `;
  const bundle = await rolldown({input:"fixture",cwd:root,platform:"browser",transform:{jsx:"react-jsx",define:{"process.env.NODE_ENV":'"test"'}},
    plugins:[{name:"fixture",resolveId(id){
      if(id==="fixture")return path.join(root,"fixture.tsx");
      if(["react","react-dom/client","react/jsx-runtime"].includes(id))return require.resolve(id);
    },load(id){if(id===path.join(root,"fixture.tsx"))return entry;}}]});
  const output=await bundle.generate({format:"iife"});await bundle.close();
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1200,height:800}});
    const css=fs.readFileSync(path.join(root,"src/styles.css"),"utf8").split(".dash-frame {").slice(1).join(".dash-frame {");
    await page.route("http://dashboard.test/",r=>r.fulfill({contentType:"text/html",body:'<style>*{box-sizing:border-box}main{display:grid;grid-template-columns:repeat(12,1fr);gap:8px}.sample{grid-column:span 6}.overflow-x-auto{overflow-x:auto}.dash-frame {'+css+'</style><main data-dash-row></main>'}));
    const open=async()=>{await page.goto("http://dashboard.test/");await page.addScriptTag({content:output.output[0].code});await page.locator("th").first().waitFor();};
    await open();
    const card=page.locator(".dash-frame"),table=page.locator("table");
    async function drag(selector,dx,dy){const b=await page.locator(selector).first().boundingBox();const x=b.x+b.width/2,y=b.y+b.height/2;
      await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+dx,y+dy,{steps:6});await page.mouse.up();}
    const grip = page.locator(".dash-frame-grip").first();
    const opacity = () => grip.evaluate((el) => getComputedStyle(el).opacity);
    await card.locator("td").first().hover();
    assert.equal(await opacity(), "0");
    await grip.hover();
    assert.equal(await opacity(), "1");
    await page.mouse.move(0, 0);
    assert.equal(await opacity(), "0");
    const before=await card.boundingBox();
    const handle = await grip.boundingBox();
    const start = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 80, start.y + 40);
    await page.mouse.move(start.x, start.y);
    await page.mouse.up();
    assert.deepEqual(await card.boundingBox(), before);
    await drag(".dash-frame-grip",140,80);
    const after=await card.boundingBox();assert.ok(after.width>before.width+100 && after.height>before.height+50);
    await drag(".dash-col-grip",200,0);assert.ok((await table.boundingBox()).width>after.width+100);
    await open();assert.equal(Math.round((await card.boundingBox()).width),Math.round(after.width));assert.ok((await table.boundingBox()).width>after.width+100);
    await page.getByRole("button",{name:"Auto-fit columns"}).click();
    assert.ok(Math.abs((await card.boundingBox()).width-(await table.boundingBox()).width)<2);
    await drag(".dash-frame-grip",-160,0);
    assert.ok(Math.abs((await card.boundingBox()).width-(await table.boundingBox()).width)<2);
    await page.evaluate(()=>window.mount(true));await page.waitForFunction(()=>!document.querySelector(".dash-frame-grip"));assert.equal(await page.locator(".dash-col-grip").count(),0);
    await page.evaluate(()=>{
      const row=document.querySelector("main");
      row.className="dashboard-flow";
      Object.assign(row.style,{display:"flex",flexWrap:"wrap",gap:"12px"});
      window.flow();
    });
    const frames=page.locator(".dash-frame");
    await frames.nth(2).waitFor();
    const first=await frames.first().boundingBox();
    assert.equal((await frames.nth(2).boundingBox()).y,first.y);
    await drag(".dash-frame-grip",140,0);
    assert.ok((await frames.nth(2).boundingBox()).y>first.y);
    await drag(".dash-frame-grip",-145,0);
    assert.equal((await frames.nth(2).boundingBox()).y,first.y);
  }finally{await browser.close();}
});
