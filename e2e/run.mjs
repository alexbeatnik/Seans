// Тести інтерфейсу в браузері Manul: справжня апка, підставні диск і плеєр. Телевізор і NAS не потрібні.
//
//   node e2e/run.mjs                     усі сценарії
//   node e2e/run.mjs --tags smoke        лише основні
//   node e2e/run.mjs tests/list.hunt     один сценарій
//   node e2e/run.mjs --html-report       звіт у e2e/reports/
//   node e2e/run.mjs --stand             лише відкрити стенд, щоб подивитися самому
//
// Потрібен Manul: pip install manul-browser або npm install -g manul-browser. Інший шлях до нього — змінна MANUL.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), app = path.resolve(here, '../app');

/* ---------- Підставний диск ---------- */

const GB = 1024 ** 3;
const video = (name) => ({ name, size: 1.7 * GB });
const dir = (name) => ({ name, dir: true, size: 0 });
const disk = {
  'Серіали': [dir('Обрій'), dir('Маяк'), dir('Порожня'), dir('Фільм (2010)')],
  'Серіали/Обрій': [dir('Сезон 1'), dir('Сезон 2')],
  'Серіали/Обрій/Сезон 1': [10, 2, 1, 3].map((n) => video(`Обрій.S01E${n}.WEB-DL.1080p.mkv`)).concat({ name: 'Обрій.S01E1.WEB-DL.1080p.uk.srt', size: 90 }),
  'Серіали/Обрій/Сезон 2': [video('Обрій.S02E01.mkv')],
  'Серіали/Маяк': Array.from({ length: 3000 }, (_, i) => video(`Маяк.S${Math.floor(i / 100) + 1}E${i % 100 + 1}.mkv`)),
  'Серіали/Порожня': [{ name: 'нотатки.txt', size: 10 }],
  'Серіали/Фільм (2010)': [video('Фільм (2010).mp4')],
  'Кіно': [dir('Комедії'), dir('Драми'), dir('Казки'), video('Літо (2019).mkv'), video('Зіпсоване (2020).avi')],
  'Кіно/Комедії': [video('Весела ніч (2001).mp4')],
  'Кіно/Драми': [video('Тиха ніч (2002).mp4')],
  'Кіно/Казки': [video('Зимова ніч (2003).mp4')],
};
let journal = '';
const srt = '1\n00:00:00,000 --> 00:30:00,000\nСубтитри з диска\n';

/* Мережа: home — диск знайдеться, empty — ні, slow — відповідає за секунду, down — вхід є, а папок не віддає. Вибирається адресою ?net=… */
function bridge(net, way, body, send) {
  const [what, ...rest] = way.split('/');
  if (what === 'scan') return send(200, { nas: net !== 'empty' && net !== 'down' && way.endsWith('/1-64') ? [{ host: 'nas.test', name: 'Домашній диск' }] : [] });
  if (what === 'nas') {
    const f = new URLSearchParams(body);
    if (f.get('host') !== 'nas.test') return send(502, { error: 'network' });
    if (f.get('user') !== 'olena' || f.get('pass') !== 'stand') return send(401, { error: 'auth' });
    return send(200, { shares: ['Серіали', 'Кіно'] });
  }
  const key = rest.slice(1).join('/');
  if (net === 'down') return send(502, { error: 'network' });
  if (what === 'log') { journal += body; return send(200, {}); }
  if (what === 'list') return disk[key] ? setTimeout(() => send(200, { items: disk[key] }), net === 'slow' ? 1000 : 0) : send(404, { error: 'notfound' });
  if (what === 'file' && key.endsWith('.srt')) return send(200, srt);
  return send(404, { error: 'notfound' });
}

/* ---------- Стенд ---------- */

const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png' };
const server = http.createServer(async (q, r) => {
  const p = decodeURIComponent(new URL(q.url, 'http://x').pathname);
  const send = (status, data, type = 'text/plain') => {
    r.writeHead(status, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' });
    r.end(typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data));
  };
  if (p.startsWith('/bridge/')) {
    let body = '';
    for await (const part of q) body += part;
    const [net, ...way] = p.slice('/bridge/'.length).split('/');
    return bridge(net, way.join('/'), body, send);
  }
  if (p === '/journal') return send(200, journal);
  if (p === '/$WEBAPIS/webapis/webapis.js') return send(200, fs.readFileSync(path.join(here, 'tv.js')), types.js);
  if (p === '/js/config.js') return send(200, "var CONFIG = { BRIDGE: '/bridge/' + (/[?&]net=(\\w+)/.exec(location.search) || ['', 'home'])[1] };", types.js);
  const file = path.join(app, p === '/' ? 'index.html' : p);
  if (!file.startsWith(app + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(404, '');
  return send(200, fs.readFileSync(file), types[file.split('.').pop()]);
});
await new Promise((ok) => server.listen(Number(process.env.E2E_PORT) || 0, '127.0.0.1', ok));
const site = `http://127.0.0.1:${server.address().port}`;

const args = process.argv.slice(2);
if (args.includes('--stand')) console.log(`${site}  (диск nas.test, логін olena, пароль stand; ?net=empty і ?net=slow — інша мережа; ?usb=a і ?usb=ab — вставлені флешки)`);
else {
  const manul = process.env.MANUL || 'manul', targets = args.some((a) => a.endsWith('.hunt')) ? [] : ['tests/'];
  const run = spawn(manul, ['run', '--var', `site=${site}`, ...args, ...targets], { cwd: here, stdio: 'inherit' });
  run.on('error', (e) => { console.error(`Не вдалося запустити Manul (${manul}): ${e.message}\nВстановіть: pip install manul-browser`); process.exit(1); });
  run.on('exit', (code) => process.exit(code ?? 1));
}
