// Isolated browser layout check: synthetic queue data, no server or database.
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import esbuild from "esbuild";
import { chromium, expect } from "@playwright/test";

const root = fileURLToPath(new URL("..", import.meta.url));
const bundle = await esbuild.build({
  stdin: { resolveDir: root, loader: "tsx", contents: `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueueScreen} from './src/features/collections/ui/queue-screen';
    import {QUEUE_TABS} from './src/features/collections/domain/queue';
    import styles from './src/features/collections/ui/collections.module.css';
    createRoot(document.getElementById('root')).render(<main className={styles.page}>
      <QueueScreen tab="INSURANCE" counts={Object.fromEntries(QUEUE_TABS.map(t=>[t.key,0]))} rows={[]} totalRows={0}
        filters={{bucket:'',aging:'D61_90',type:'',q:'',status:''}} collectors={[{id:'test',name:'Synthetic collector'}]}
        lastImport={{committedAt:'2026-12-20',asOfDate:'2026-12-20'}} importedToday canImport={false}
        summary={{brokenPromises:0,promisesDueToday:0,pastDueAccounts:0,pastDueCents:0,contactedToday:0}} />
    </main>);` },
  bundle: true, write: false, outdir: tmpdir(), jsx: "automatic",
  plugins: [{ name: "isolated-next-navigation", setup(build) {
    build.onResolve({ filter: /^next\/(link|navigation)$/ }, args => ({ path: args.path, namespace: "navigation-stub" }));
    build.onLoad({ filter: /.*/, namespace: "navigation-stub" }, args => ({
      loader: "jsx", resolveDir: root, contents: args.path === "next/link"
        ? "import React from 'react'; export default function Link(props){return <a {...props}/>;}"
        : "export function useRouter(){return {push(){}};}"
    }));
  }}]
});
const browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : undefined, headless: true });
try {
  for (const width of [1600, 1024, 768, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.setContent('<html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>');
    await page.addStyleTag({ content: `body{font:16px Arial;margin:0}*{box-sizing:border-box}${bundle.outputFiles.find(f => f.path.endsWith('.css')).text}` });
    await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js')).text });
    const form = page.getByRole('search', { name: 'Search and filter the queue' });
    const disclosure = form.locator('summary');
    const aging = form.getByLabel('Portfolio aging');
    await expect(aging).toBeVisible();
    await expect(aging).toHaveValue('D61_90');
    const geometry = async () => form.evaluate(el => {
      const r = el.getBoundingClientRect();
      const controls = [...el.querySelectorAll('details select,fieldset select,fieldset input,button')].filter(e => e.getBoundingClientRect().width > 0);
      const bottom = Math.max(...controls.map(e => e.getBoundingClientRect().bottom));
      return {
        contained: controls.every(e => { const b = e.getBoundingClientRect(); return b.left >= Math.max(0,r.left)-1 && b.right <= Math.min(innerWidth,r.right)+1; }),
        resultsBelow: document.querySelector('[aria-label="Quick date searches"]').getBoundingClientRect().top >= bottom,
        height: r.height
      };
    });
    const expanded = await geometry();
    expect(expanded.contained, `controls within form at ${width}px`).toBe(true);
    expect(expanded.resultsBelow, `results not obscured at ${width}px`).toBe(true);
    await disclosure.click();
    await expect(aging).toBeHidden();
    expect((await geometry()).height).toBeLessThan(expanded.height);
    await disclosure.focus();
    await disclosure.press('Enter');
    await expect(aging).toBeVisible();
    await expect(aging).toHaveValue('D61_90');
    await expect(form.getByRole('button', { name: 'Search' })).toBeVisible();
    await expect(form.getByRole('link', { name: 'Clear' })).toHaveAttribute('href','/collections/queue?tab=INSURANCE');
    console.log(`Queue filter layout passed at ${width}px`);
    await page.close();
  }
} finally { await browser.close(); }
