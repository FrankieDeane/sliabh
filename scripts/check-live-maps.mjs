/**
 * Chequeo del sitio publicado: abre /mapas y /rutas en Chromium y confirma
 * que el mapa 3D (public/parques.html, dentro de un iframe) realmente carga:
 * MapLibre presente, canvas dibujado, tiles satelitales respondiendo y sin
 * el cartel de "mapa no disponible". Guarda capturas y un resumen.
 *
 *   node scripts/check-live-maps.mjs [https://sliabh.com.ar]
 */
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';

const BASE = (process.argv[2] || process.env.SITE_URL || 'https://sliabh.com.ar').replace(/\/$/, '');
const OUT = process.env.OUT_DIR || 'live-maps-report';
const PAGES = ['/mapas', '/rutas'];
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'] });
const lines = [];
let failures = 0;
const log = (s) => { console.log(s); lines.push(s); };

for (const path of PAGES) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  const failed = [];
  const tiles = { ok: 0, bad: 0, hosts: new Set() };
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e).slice(0, 300)));
  page.on('requestfailed', (r) => failed.push(`${r.failure()?.errorText} ${r.url().slice(0, 200)}`));
  page.on('response', (r) => {
    const u = r.url();
    if (/MapServer\/tile|\/tile\/\d+\/\d+\/\d+|terrarium/.test(u)) {
      tiles.hosts.add(new URL(u).host);
      if (r.status() < 400) tiles.ok++; else { tiles.bad++; failed.push(`${r.status()} ${u.slice(0, 200)}`); }
    }
    if (r.status() >= 400 && !/MapServer\/tile|terrarium/.test(u)) failed.push(`${r.status()} ${u.slice(0, 200)}`);
  });

  log(`\n## ${BASE}${path}`);
  const t0 = Date.now();
  let status = 0;
  try {
    const resp = await page.goto(BASE + path, { waitUntil: 'domcontentloaded', timeout: 45000 });
    status = resp?.status() ?? 0;
  } catch (e) { errors.push('goto: ' + e.message); }
  log(`HTTP ${status}`);

  // Las páginas pueden cargar el iframe recién al bajar o tocar: hacemos scroll.
  await page.waitForTimeout(4000);
  await page.mouse.wheel(0, 600);
  let frame = null;
  for (let i = 0; i < 30 && !frame; i++) {
    frame = page.frames().find((f) => f.url().includes('parques.html'));
    if (!frame) await page.waitForTimeout(1000);
  }
  let info = { iframe: !!frame };
  if (frame) {
    try {
      await frame.waitForSelector('#map canvas', { timeout: 30000 });
    } catch {}
    await page.waitForTimeout(15000);
    info = await frame.evaluate(() => {
      const fb = document.getElementById('mapFallback');
      const c = document.querySelector('#map canvas');
      return {
        iframe: true,
        maplibre: typeof window.maplibregl !== 'undefined',
        canvas: !!c, canvasSize: c ? `${c.width}x${c.height}` : null,
        fallbackVisible: !!(fb && getComputedStyle(fb).display !== 'none'),
        fallbackText: fb ? fb.innerText.slice(0, 200) : null,
        bodyText: document.body.innerText.slice(0, 200),
      };
    }).catch((e) => ({ iframe: true, evalError: e.message }));
  }
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  await page.screenshot({ path: `${OUT}/${path.slice(1)}.png` });

  const ok = info.iframe && info.maplibre && info.canvas && !info.fallbackVisible && tiles.ok > 0;
  if (!ok) failures++;
  log(`${ok ? '✓ OK' : '✗ FALLA'} (${secs}s)`);
  log('mapa: ' + JSON.stringify(info));
  log(`tiles: ${tiles.ok} ok, ${tiles.bad} con error, servidores: ${[...tiles.hosts].join(', ') || 'ninguno'}`);
  if (errors.length) log('errores de consola:\n  - ' + [...new Set(errors)].slice(0, 15).join('\n  - '));
  if (failed.length) log('pedidos fallidos:\n  - ' + [...new Set(failed)].slice(0, 20).join('\n  - '));
  await page.close();
}
await browser.close();
await writeFile(`${OUT}/resumen.md`, lines.join('\n') + '\n');
process.exit(failures ? 1 : 0);
