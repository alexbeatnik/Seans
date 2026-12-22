// Перевірка без телевізора: віддає апку й запускає той самий модуль, що читає NAS. На телевізор не потрапляє.
// NAS справжній: адресу, логін і пароль вписують у самій апці. Модуль зберігає їх лише в пам'яті, браузер у сховищі цієї сторінки.
const http = require('http'), fs = require('fs'), path = require('path'), { spawn, execFileSync } = require('child_process');
const PORT = 8765, APP = path.join(__dirname, '../app'), NATIVE = path.join(__dirname, '../native'), BIN = path.join(NATIVE, 'build/nas');
const key = require('crypto').randomBytes(12).toString('hex');
fs.mkdirSync(path.dirname(BIN), { recursive: true });
execFileSync('cc', ['-std=c99', '-D_DARWIN_C_SOURCE', '-D_GNU_SOURCE', '-O2', '-Wall', '-o', BIN, ...['hash.c', 'smb.c', 'main.c'].map((f) => path.join(NATIVE, f)), '-lpthread'], { stdio: 'inherit' });
const nas = spawn(BIN, [key], { stdio: ['ignore', 'pipe', 'inherit'] });
process.on('exit', () => nas.kill());
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit());
nas.on('exit', (c) => { console.log('модуль зупинився, код ' + c); process.exit(1); });
let bridge = '';
nas.stdout.on('data', (d) => { const m = /port:(\d+)/.exec(d); if (m) bridge = `http://127.0.0.1:${m[1]}/${key}`; });
const types = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', png: 'image/png' };
http.createServer((q, r) => {
  const p = decodeURIComponent(new URL(q.url, 'http://x').pathname);
  const js = (s) => { r.writeHead(200, { 'Content-Type': types.js, 'Cache-Control': 'no-store' }); r.end(s); };
  if (p === '/$WEBAPIS/webapis/webapis.js') return js(fs.readFileSync(path.join(__dirname, 'avplay-shim.js')));
  if (p === '/js/config.js') return js(`var CONFIG = { BRIDGE: '${bridge}' };`);
  const f = path.join(APP, p === '/' ? 'index.html' : p);
  if (!f.startsWith(APP + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': types[f.split('.').pop()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(f).pipe(r);
}).listen(PORT, '127.0.0.1', () => console.log('http://localhost:' + PORT));
