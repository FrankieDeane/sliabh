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
const PAGES = (process.env.PAGES || '/mapas,/rutas').split(',');
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'] });
const lines = [];
let failures = 0;
const log = (s) => { console.log(s); lines.push(s); };

const PROFILES = [
  { name: 'compu', ctx: { viewport: { width: 1280, height: 900 }, locale: 'es-AR' } },
  { name: 'celu', ctx: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: 'es-AR',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' } },
];

// Letras del mapa (nombres de parques y senderos): si el servidor de fuentes
// no las tiene, el mapa se ve pero sin carteles.
for (const stack of ['Open Sans Bold,Arial Unicode MS Bold', 'Open Sans Bold', 'Open Sans Semibold', 'Noto Sans Bold']) {
  const r = await fetch(`https://demotiles.maplibre.org/font/${encodeURIComponent(stack)}/0-255.pbf`).catch(() => null);
  log(`fuente demotiles "${stack}": ${r ? r.status : 'sin respuesta'}`);
}
const local = await fetch(`${BASE}/fonts/Open%20Sans%20Bold/0-255.pbf`).catch(() => null);
log(`fuente propia /fonts/Open Sans Bold: ${local ? local.status + ' ' + local.headers.get('content-type') : 'sin respuesta'}`);

for (const profile of PROFILES)
for (const path of PAGES) {
  const context = await browser.newContext(profile.ctx);
  const page = await context.newPage();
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

  log(`\n## ${BASE}${path} (${profile.name})`);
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
  let frame = page.url().includes('parques.html') ? page.mainFrame() : null;
  // En el celular, /rutas muestra el mapa recién al tocar "Mapa".
  if (!frame) await page.getByText(/^(Ver mapa|View map|Mapa|Map)$/).first().click({ timeout: 3000 }).catch(() => {});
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
  await page.screenshot({ path: `${OUT}/${path.slice(1)}-${profile.name}.png` });

  // Compu, /mapas: al abrir un parque, el mapa 3D de la derecha tiene que
  // mostrar los senderos (no solo terreno pelado).
  let detailOk = true;
  if (frame && profile.name === 'compu' && path === '/mapas') {
    for (const park of ['Parque Nacional Nahuel Huapi', 'Parque Nacional Talampaya']) {
      await frame.evaluate((n) => renderPanel(parks.find((x) => x.name === n)), park).catch(() => {});
      await page.waitForTimeout(15000);
      const d = await frame.evaluate(() => {
        const g = window._parkGlMap;
        if (!g) return { detailMap: false };
        const has = (id) => !!g.getLayer(id);
        return {
          detailMap: true, loaded: !!g._loaded, zoom: +g.getZoom().toFixed(2),
          sliabhLines: has('sliabh-detail-line') ? g.queryRenderedFeatures({ layers: ['sliabh-detail-line'] }).length : -1,
          osmLines: has('osm-detail-line') ? g.queryRenderedFeatures({ layers: ['osm-detail-line'] }).length : -1,
        };
      }).catch((e) => ({ evalError: e.message }));
      await page.screenshot({ path: `${OUT}/mapas-compu-${park.split(' ').pop().toLowerCase()}.png` });
      log(`mapa 3D de ${park}: ${JSON.stringify(d)}`);
      // Nahuel Huapi siempre tiene senderos propios (Bariloche) cerca.
      if (park.includes('Nahuel') && !(d.loaded && d.sliabhLines > 0)) detailOk = false;
    }
    if (!detailOk) log('mapa 3D: abre sin senderos');
  }

  const fontErr = failed.filter((f) => f.startsWith('404') && f.includes('/font/'));
  const wiki429 = failed.filter((f) => f.startsWith('429') && f.includes('wikipedia.org'));
  const ok = info.iframe && info.maplibre && info.canvas && !info.fallbackVisible && tiles.ok > 0
    && !fontErr.length && !wiki429.length && detailOk;
  if (fontErr.length) log(`letras del mapa: ${fontErr.length} fuentes no encontradas (no se ven los nombres)`);
  if (wiki429.length) log(`fotos: Wikipedia rechazó ${wiki429.length} pedidos por exceso (429)`);
  if (!ok) failures++;
  log(`${ok ? '✓ OK' : '✗ FALLA'} (${secs}s)`);
  log('mapa: ' + JSON.stringify(info));
  log(`tiles: ${tiles.ok} ok, ${tiles.bad} con error, servidores: ${[...tiles.hosts].join(', ') || 'ninguno'}`);
  if (errors.length) log('errores de consola:\n  - ' + [...new Set(errors)].slice(0, 15).join('\n  - '));
  if (failed.length) log('pedidos fallidos:\n  - ' + [...new Set(failed)].slice(0, 20).join('\n  - '));
  await context.close();
}
await browser.close();
await writeFile(`${OUT}/resumen.md`, lines.join('\n') + '\n');
process.exit(failures ? 1 : 0);
