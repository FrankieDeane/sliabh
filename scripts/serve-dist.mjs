// Servidor estático mínimo para probar el build (dist/) como lo sirve Netlify:
// /rutas → rutas.html o rutas/index.html, y si no existe, index.html.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';

const ROOT = process.argv[2] || 'dist';
const PORT = Number(process.argv[3] || 4700);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.pbf': 'application/x-protobuf' };
const isFile = (p) => stat(p).then((s) => s.isFile()).catch(() => false);

createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  for (const c of [path, `${path}.html`, join(path, 'index.html'), '/index.html']) {
    const f = join(ROOT, c);
    if (await isFile(f)) {
      res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
      res.end(await readFile(f));
      return;
    }
  }
  res.writeHead(404); res.end();
}).listen(PORT, () => console.log(`sirviendo ${ROOT} en http://localhost:${PORT}`));
