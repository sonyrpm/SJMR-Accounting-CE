// Canonical public manuals. Chromium renders editable HTML; Poppler resolves contents pages.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const common = ["ch01-start.html", "ch02-around.html", "ch03-setup.html", "ch04-users.html", "ch05-parties.html", "ch06-items.html", "ch07-selling.html", "ch08-buying.html", "ch09-banking.html", "ch10-accounting.html", "ch11-payroll.html", "ch12-reports.html", "ch13-print.html", "ch14-safety.html", "ch15-import-help.html"];
const forbidden = /\b(?:India|Indian|UAE|United\s+Arab\s+Emirates|sonyrpm)\b/i;
const norm = text => text.replace(/\u00ad/g, "").replace(/\s+/g, " ").trim().toLowerCase();
const definitions = [
  { key: "general", title: "User Manual", files: ["front.html", ...common, "p2-uae.html", "p3-india.html", "appx.html"], start: "Everything that works the same in every company" },
  { key: "vat", title: "VAT Guide", tax: "VAT", files: ["guide-front.html", "p2-uae.html"], start: "For VAT-enabled company books" },
  { key: "gst", title: "GST Guide", tax: "GST", files: ["guide-front.html", "p3-india.html"], start: "For GST-enabled company books" },
];
const filename = d => `SJMR-Accounting-${d.key === "general" ? "User-Manual" : d.tax + "-Guide"}.pdf`;

export async function buildManuals(repo, destination = path.join(repo, "docs", "PDF Manuals")) {
  const require = createRequire(path.join(repo, "package.json"));
  const { chromium } = require("playwright");
  const browser = await chromium.launch({ headless: true, ...(process.env.SJMR_MANUAL_CHROME ? { executablePath: process.env.SJMR_MANUAL_CHROME } : {}) });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-public-manuals-"));
  // Community Edition: the website folder is not in this repository, so pictures come from public/ and a missing capture is left out.
  const assetPath = name => [path.join(repo, "website", name), path.join(repo, "public", name)].find(file => fs.existsSync(file));
  const asset = name => "data:image/" + (name.endsWith(".png") ? "png" : "webp") + ";base64," + fs.readFileSync(assetPath(name)).toString("base64");
  const css = fs.readFileSync(path.join(here, "manual.css"), "utf8");
  fs.mkdirSync(destination, { recursive: true });
  try {
    for (const d of definitions) {
      let body = d.files.map(file => fs.readFileSync(path.join(here, file), "utf8")).join("\n").replaceAll("{{tax}}", d.tax || "").replace('src="sjmr-icon.png"', `src="${asset("sjmr-icon.png")}"`);
      if (forbidden.test(body)) throw new Error("Prohibited public wording in " + d.title);
      const page = await browser.newPage();
      await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>SJMR Accounting — ${d.title}</title><style>${css}</style></head><body>${body}</body></html>`);
      await page.evaluate(() => {
        document.querySelectorAll("h1 br").forEach(el => el.replaceWith(" "));
        document.querySelectorAll("table").forEach(table => {
          const row = table.querySelector("tr");
          if (row?.querySelector("th") && !table.querySelector("thead")) { const head = document.createElement("thead"); head.append(row); table.prepend(head); }
        });
      });
      // Genuine demonstration captures, clipped to document/report details. No recreated UI.
      const captures = [
        { target: "#c12", file: "images/profit-loss.png", full: [1824, 844], crop: [0, 200, 1824, 610], caption: "Demonstration profit and loss: revenue, cost of sales, expenses and net result." },
        { target: "#u2", file: "images/invoice-vat-compact.png", full: [624, 874], crop: [30, 230, 560, 170], caption: "Demonstration VAT invoice: item values, taxable amount, VAT and total." },
        { target: "#g1", file: "images/invoice-gst-modern.png", full: [679, 911], crop: [34, 209, 610, 255], caption: "Demonstration GST invoice: HSN/SAC, taxable value, component tax and total." },
      ];
      for (const c of captures) {
        if (!assetPath(c.file) || !await page.locator(c.target).count()) continue;
        const capture = await browser.newPage({viewport:{width:c.full[0],height:c.full[1]},deviceScaleFactor:1});
        await capture.setContent(`<style>body{margin:0}img{display:block}</style><img src="${asset(c.file)}">`);
        await capture.evaluate(async () => { await document.images[0].decode(); });
        const [x,y,width,height] = c.crop;
        const pixels = await capture.screenshot({type:"png",clip:{x,y,width,height}});
        await capture.close();
        await page.evaluate(({ c, src }) => {
          const target = document.querySelector(c.target); if (!target) return;
          target.querySelector("h1").insertAdjacentHTML("afterend", `<figure class="manual-capture"><img src="${src}" alt="${c.caption}"><figcaption>${c.caption}</figcaption></figure>`);
        }, { c, src: "data:image/png;base64," + pixels.toString("base64") });
      }
      const headings = await page.evaluate(() => [...document.querySelectorAll("h1,h2")].filter(el => !el.closest(".cover,.howto,.toc-wrap")).map((el, i) => {
        el.id = `section-${i}`; return { id: el.id, text: el.textContent.replace(/\s+/g, " ").trim(), level: el.tagName === "H1" ? 1 : 2 };
      }));
      const overflows = await page.evaluate(() => [...document.querySelectorAll("table,figure")].filter(el => el.scrollWidth > el.clientWidth + 2).map(el => el.tagName));
      if (overflows.length) throw new Error(d.title + " has overflowing " + overflows.join(","));
      let pages = {}, stable = false;
      const raw = path.join(work, d.key + ".pdf");
      for (let pass = 0; pass < 5; pass++) {
        await page.evaluate(({ headings, pages }) => {
          document.getElementById("toc-body").innerHTML = headings.map(h => `<div class="toc-row toc-${h.level}"><span class="t"><a href="#${h.id}">${h.text}</a></span><span class="d"></span><span class="p">${pages[h.id] || ""}</span></div>`).join("");
        }, { headings, pages });
        await page.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map(img => img.decode())); });
        await page.pdf({ path: raw, format: "A4", printBackground: true, preferCSSPageSize: true, outline: true, tagged: true, displayHeaderFooter: true, headerTemplate: "<span></span>", footerTemplate: `<div style="width:100%;font:8px Arial;color:#5b6770;padding:0 17mm;display:flex;justify-content:space-between"><span>SJMR Accounting — ${d.title}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>` });
        const texts = execFileSync("pdftotext", ["-layout", raw, "-"], { maxBuffer: 1 << 27 }).toString().split("\f").map(norm);
        let cursor = texts.findIndex((t, i) => i > 1 && t.includes(norm(d.start)));
        if (cursor < 0) throw new Error("First workflow page not found for " + d.title);
        const next = {};
        for (const h of headings) {
          const found = texts.findIndex((t, i) => i >= cursor && t.includes(norm(h.text)));
          if (found < 0) throw new Error("Contents heading not found: " + h.text);
          next[h.id] = found + 1; cursor = found;
        }
        if (JSON.stringify(next) === JSON.stringify(pages)) { stable = true; break; }
        pages = next;
      }
      if (!stable) throw new Error("Contents pagination did not converge for " + d.title);
      const out = path.join(destination, filename(d));
      execFileSync("python3", [path.join(here, "finalize-pdf.py"), raw, out, "SJMR Accounting — " + d.title]);
      const text = execFileSync("pdftotext", [out, "-"], { maxBuffer: 1 << 27 }).toString();
      if (forbidden.test(text)) throw new Error("Prohibited PDF text in " + out);
      console.log(JSON.stringify({ file: filename(d), bytes: fs.statSync(out).size, headings: headings.length, pages: Math.max(...Object.values(pages)) }));
      await page.close();
    }
  } finally { await browser.close(); fs.rmSync(work, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await buildManuals(path.resolve(process.argv[2] || path.join(here, "../..")));
