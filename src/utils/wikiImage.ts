/**
 * Resolve a representative photo for a place from Wikimedia / Wikipedia at
 * runtime (in the browser). Many cards historically used random stock photos;
 * this fetches the lead image of the best-matching Spanish Wikipedia article
 * (which is a Wikimedia Commons image, free and valid for commercial reuse with
 * attribution). The fetch runs client-side, so it works even where the build
 * environment cannot reach Wikimedia.
 */

const cache = new Map<string, string | null>();
const inflight = new Map<string, Promise<string | null>>();

// Wikipedia corta con 429 ("demasiados pedidos") cuando una página como
// /rutas pide decenas de fotos a la vez, y las tarjetas quedaban sin foto.
// Por eso: pocos pedidos simultáneos, reintento con espera ante un 429, y lo
// encontrado se guarda en el navegador para no volver a pedirlo.
const MAX_PARALLEL = 2;
let running = 0;
const waiting: Array<() => void> = [];
async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= MAX_PARALLEL) await new Promise<void>((r) => waiting.push(r));
  running++;
  try { return await fn(); } finally {
    running--;
    waiting.shift()?.();
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const STORE_KEY = 'sliabh.wikiImage.v1';
const FOUND_TTL = 30 * 24 * 3600 * 1000; // 30 días
const MISS_TTL = 3 * 24 * 3600 * 1000; // 3 días si no había foto
type Stored = Record<string, { u: string | null; t: number }>;
function readStore(): Stored {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORE_KEY) : null;
    return raw ? JSON.parse(raw) : {};
  } catch { return {}; }
}
function saveToStore(query: string, url: string | null) {
  try {
    if (typeof localStorage === 'undefined') return;
    const s = readStore();
    s[query] = { u: url, t: Date.now() };
    localStorage.setItem(STORE_KEY, JSON.stringify(s));
  } catch { /* lleno o bloqueado: no pasa nada */ }
}
function fromStore(query: string): string | null | undefined {
  const e = readStore()[query];
  if (!e) return undefined;
  const ttl = e.u ? FOUND_TTL : MISS_TTL;
  return Date.now() - e.t < ttl ? e.u : undefined;
}

const API = 'https://es.wikipedia.org/w/api.php';

// Hand-picked Wikimedia Commons photos for specific places (provided by the
// team). Matched by a normalized substring of the query/place name, so they
// take precedence over the automatic Wikipedia lookup.
const PHOTO_OVERRIDES: Array<[string, string]> = [
  ['sierra valdivieso', 'https://upload.wikimedia.org/wikipedia/commons/thumb/2/2d/Cormorant_Island_Patagonia.jpg/960px-Cormorant_Island_Patagonia.jpg'],
  ['bahia mitre', 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/77/ARG-2016-Aerial-Tierra_del_Fuego_%28Ushuaia%29%E2%80%93Valle_Carbajal_01.jpg/960px-ARG-2016-Aerial-Tierra_del_Fuego_%28Ushuaia%29%E2%80%93Valle_Carbajal_01.jpg'],
  ['laguna submarino', 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/77/ARG-2016-Aerial-Tierra_del_Fuego_%28Ushuaia%29%E2%80%93Valle_Carbajal_01.jpg/960px-ARG-2016-Aerial-Tierra_del_Fuego_%28Ushuaia%29%E2%80%93Valle_Carbajal_01.jpg'],
  ['baliza', 'https://upload.wikimedia.org/wikipedia/commons/thumb/8/8d/Bird_Tail_Divide%2C_Montana_04.jpg/960px-Bird_Tail_Divide%2C_Montana_04.jpg'],
  ['iguazu', 'https://upload.wikimedia.org/wikipedia/commons/thumb/f/f0/Cataratas027.jpg/960px-Cataratas027.jpg'],
  ['calilegua', 'https://upload.wikimedia.org/wikipedia/commons/thumb/3/39/Camino_interno_Parque_Nacional_Calilegua_%28Jujuy%29.jpg/960px-Camino_interno_Parque_Nacional_Calilegua_%28Jujuy%29.jpg'],
  ['chaco', 'https://upload.wikimedia.org/wikipedia/commons/thumb/c/c4/Flor_de_Ceiba_chodatii_%28Palo_borracho_blanco%29%2C_Ciudad_de_Resistencia_%28Chaco%2C_Argentina%29.jpg/960px-Flor_de_Ceiba_chodatii_%28Palo_borracho_blanco%29%2C_Ciudad_de_Resistencia_%28Chaco%2C_Argentina%29.jpg'],
  ['el rey', 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/49/San_Francisco%2C_Jujuy.jpg/960px-San_Francisco%2C_Jujuy.jpg'],
  ['los arrayanes', 'https://upload.wikimedia.org/wikipedia/commons/thumb/b/bb/Parque_Nacional_Los_Arrayanes.jpg/960px-Parque_Nacional_Los_Arrayanes.jpg'],
  ['laguna blanca', 'https://commons.wikimedia.org/wiki/Special:FilePath/Laguna_Blanca,_San_Juan,_Argentina.jpg'],
];

function normalize(s: string): string {
  return (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/** Returns a hand-picked override photo for `query`, or null. */
export function getPhotoOverride(query: string): string | null {
  const n = normalize(query);
  for (const [key, url] of PHOTO_OVERRIDES) {
    if (n.includes(key)) return url;
  }
  return null;
}

/** Build a MediaWiki search→pageimages URL that returns a 600px thumbnail. */
function buildUrl(query: string): string {
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    origin: '*',
    generator: 'search',
    gsrsearch: query,
    gsrlimit: '1',
    prop: 'pageimages',
    piprop: 'thumbnail',
    pithumbsize: '800',
  });
  return `${API}?${params.toString()}`;
}

/**
 * Returns a Wikimedia image URL for `query` (e.g. "Parque Nacional Iguazú"),
 * or null if none is found. Results are cached for the session.
 */
export async function fetchWikiImage(query: string): Promise<string | null> {
  if (!query) return null;
  const override = getPhotoOverride(query);
  if (override) return override;
  if (cache.has(query)) return cache.get(query)!;
  if (inflight.has(query)) return inflight.get(query)!;
  const stored = fromStore(query);
  if (stored !== undefined) { cache.set(query, stored); return stored; }

  const p = withSlot(async () => {
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await fetch(buildUrl(query));
        if (res.status === 429 || res.status >= 500) {
          const ra = Number(res.headers.get('retry-after'));
          await sleep(ra > 0 ? Math.min(ra, 10) * 1000 : 1500 * (attempt + 1));
          continue;
        }
        const data = await res.json();
        const pages = data?.query?.pages;
        const first: any = pages ? Object.values(pages)[0] : null;
        const src: string | null = first?.thumbnail?.source || null;
        cache.set(query, src);
        saveToStore(query, src);
        return src;
      } catch {
        // sin red o respuesta rara: no lo damos por "sin foto" para siempre
        break;
      }
    }
    // Falló por límite o red: null en esta sesión, sin guardarlo en el navegador.
    cache.set(query, null);
    return null;
  });

  inflight.set(query, p);
  const out = await p;
  inflight.delete(query);
  return out;
}
