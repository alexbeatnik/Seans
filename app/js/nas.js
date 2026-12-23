/*
 * Папки з NAS, а через App.Usb і з флешок. Мережевий диск читає модуль nas/nas.nmf (Native Client), що працює в самому телевізорі;
 * апка й плеєр звертаються до нього по HTTP на 127.0.0.1.
 */
App.Nas = (function () {
    var VIDEO = /\.(mp4|m4v|mov|webm|mkv|avi|wmv|flv|mpg|mpeg|ts|m2ts|mts|3gp|ogv|vob)$/i;
    var HIDDEN = /^(\.|@|#recycle$|\$RECYCLE\.BIN$|System Volume Information$)/i;
    /* Mac записує на NAS знаки, яких не любить Windows, особливими символами */
    var SFM = { '\uF020': '"', '\uF021': '*', '\uF022': '/', '\uF023': '<', '\uF024': '>', '\uF025': '?', '\uF026': '\\', '\uF027': '|', '\uF028': ' ', '\uF029': '.' };
    var base = '', dead = false, waiting = [], timer = null, tries = 0, nases = [], folders = [], cache = {}, moved = {};

    function read(k) {
        var list;
        try { list = JSON.parse(App.store.get(k)); } catch (e) { return []; }
        return Array.isArray(list) ? list : [];
    }
    function write() {
        App.store.set('nas', JSON.stringify(nases));
        App.store.set('folders', JSON.stringify(folders));
    }

    /* ---------- Модуль ---------- */

    function init() {
        nases = read('nas');
        folders = read('folders');
        if (CONFIG.BRIDGE) { up(CONFIG.BRIDGE); } else { start(); }
    }

    function start() {
        var box = document.getElementById('nas_module'), key = '', e = document.createElement('embed'), i;
        for (i = 0; i < 4; i++) { key += Math.random().toString(36).slice(2, 8); }
        base = '';
        dead = false;
        App.clear(box);
        function on(name, fn) { e.addEventListener(name, fn, true); }
        on('message', function (m) {
            var port = /^port:(\d+)$/.exec(String(m.data));
            if (!port) { return; }
            if (port[1] !== '0') { up('http://127.0.0.1:' + port[1] + '/' + key); } else if (base) { again(); } else { down(); }
        });
        on('error', down);
        /* модуль упав або втратив порт: піднімаємо знову, але не без кінця */
        function again() { if (tries++ < 3) { start(); } else { down(); } }
        on('crash', again);
        e.setAttribute('type', 'application/x-nacl');
        e.setAttribute('width', 0);
        e.setAttribute('height', 0);
        e.setAttribute('key', key);
        e.setAttribute('src', 'nas/nas.nmf');
        clearTimeout(timer);
        timer = setTimeout(down, 20000);
        box.appendChild(e);
    }

    function down() {
        clearTimeout(timer);
        base = '';
        dead = true;
        flush();
    }

    function up(url) {
        var left = nases.length;
        clearTimeout(timer);
        dead = false;
        base = url;
        function one() { if (left-- <= 0) { flush(); } }
        nases.forEach(function (n) { raw('POST', '/nas', form(n), one); });
        one();
    }

    function flush() {
        var list = waiting;
        waiting = [];
        list.forEach(function (fn) { fn(); });
    }

    /* fn виконається, коли модуль запрацює або стане ясно, що не запрацює. */
    function whenReady(fn) {
        if (base || dead) { fn(); return; }
        waiting.push(fn);
    }

    function form(n) {
        return ['id', 'host', 'user', 'pass', 'check'].map(function (k) { return k + '=' + encodeURIComponent(n[k] || ''); }).join('&');
    }

    function raw(method, path, body, cb, binary) {
        var x = new XMLHttpRequest(), done = false, wait;
        function finish(err, data) {
            if (done) { return; }
            done = true;
            clearTimeout(wait);
            cb(err, data);
        }
        wait = setTimeout(function () { finish({ kind: 'network' }); x.abort(); }, 30000);
        x.open(method, base + path, true);
        if (binary) { x.responseType = 'arraybuffer'; }
        if (body) { x.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded'); }
        x.onreadystatechange = function () {
            var data = null;
            if (x.readyState !== 4) { return; }
            if (!x.status) { finish({ kind: 'module' }); return; }
            if (binary) { finish(x.status === 200 ? null : { kind: 'other' }, x.response); return; }
            try { data = JSON.parse(x.responseText); } catch (e) { /* нижче */ }
            if (x.status !== 200 || !data) { finish({ kind: (data && data.error) || 'other' }); return; }
            finish(null, data);
        };
        x.send(body || null);
    }

    function send(method, path, body, cb, binary) {
        whenReady(function () {
            if (dead) { cb({ kind: 'module' }); return; }
            raw(method, path, body, cb, binary);
        });
    }

    /* ---------- Перелік ---------- */

    function url(key) { return key.split('/').map(encodeURIComponent).join('/'); }
    function shown(name) { return name.replace(/[\uF020-\uF029]/g, function (c) { return SFM[c]; }); }

    /* Природний порядок, як у «Здибанці»: «Серія 2» перед «Серія 10». */
    function natural(a, b) {
        var x = a.parts, y = b.parts, i, d;
        for (i = 0; i < Math.min(x.length, y.length); i++) {
            d = i % 2 ? x[i] - y[i] : x[i].localeCompare(y[i]);
            if (d) { return d; }
        }
        return x.length - y.length;
    }

    function sortNames(list) {
        list.forEach(function (f) { f.parts = f.name.toLowerCase().split(/(\d+)/); });
        list.sort(natural);
        list.forEach(function (f) { f.parts = null; });
    }

    /* Субтитри поруч: «Фільм.srt», «Фільм.uk.srt» до «Фільм.mkv» */
    function indexSubs(items) {
        var index = Object.create(null);
        items.forEach(function (x) {
            var name = x.name.toLowerCase(), dot, stem;
            if (x.dir || x.size >= 5e6 || !/\.srt$/.test(name) || HIDDEN.test(name)) { return; }
            for (dot = name.indexOf('.'); dot >= 0; dot = name.indexOf('.', dot + 1)) {
                stem = name.slice(0, dot);
                if (!index[stem]) { index[stem] = []; }
                index[stem].push(x.name);
            }
        });
        return index;
    }

    function subsFor(name, key, srt) {
        var stem = name.replace(/\.[^.]+$/, '').toLowerCase();
        if (!srt[stem]) { return null; }
        return srt[stem].map(function (s) {
            var mark = s.slice(stem.length + 1).replace(/\.?srt$/i, '');
            return { key: key + '/' + s, lang: App.Lang.code(mark.split(/[.\s_-]/)[0]), mark: mark, forced: /forced|форс/i.test(mark) };
        });
    }

    /* ---------- Пошук дисків у мережі ---------- */

    /* Адреса самого телевізора: cb('192.168.0.5') або cb('') */
    function ownIp(cb) {
        var left = ['WIFI_NETWORK', 'ETHERNET_NETWORK'], done = false;
        function finish(ip) { if (!done) { done = true; cb(ip); } }
        function next() {
            var name = left.shift();
            if (!name) { finish(''); return; }
            try {
                tizen.systeminfo.getPropertyValue(name, function (v) {
                    if (/^\d+(\.\d+){3}/.test(v.ipAddress) && !/^0\./.test(v.ipAddress)) { finish(v.ipAddress); } else { next(); }
                }, next);
            } catch (e) { next(); }
        }
        setTimeout(function () { finish(''); }, 3000);
        next();
    }

    /* each({host, name}) на кожен знайдений диск, done(err) наприкінці. Повертає функцію, яка спиняє пошук. */
    function scan(each, done) {
        var parts = ['1-64', '65-128', '129-192', '193-254'], jobs = [], seen = {}, stopped = false, worked = false, last = null;
        function next() {
            var job = jobs.shift();
            if (stopped) { return; }
            if (!job) { done(worked ? null : last); return; }
            send('GET', '/scan/' + job, null, function (err, r) {
                if (stopped) { return; }
                if (err) { last = err; } else {
                    worked = true;
                    r.nas.forEach(function (n) { if (!seen[n.host] && !stopped) { seen[n.host] = 1; each(n); } });
                }
                next();
            });
        }
        ownIp(function (ip) {
            /* адреса невідома: беремо мережу знайомих NAS і звичайні домашні */
            var nets = ip ? [ip] : nases.map(function (n) { return n.host; }).filter(function (h) { return /^\d+(\.\d+){3}$/.test(h); }).concat(['192.168.0.1', '192.168.1.1']), used = {};
            nets.forEach(function (n) {
                var net = n.replace(/\.\d+(:|$)/, '.$1');
                if (used[net]) { return; }
                used[net] = 1;
                parts.forEach(function (part) { jobs.push((ip || net.replace(/\.$/, '.0')) + '/' + part); });
            });
            next();
        });
        return function () { stopped = true; };
    }

    /* Роутер міг дати NAS іншу адресу: шукаємо його за назвою. cb(true), якщо знайшли на новому місці. */
    function relocate(n, cb) {
        var stop;
        if (!n || !n.name || Date.now() - (moved[n.id] || 0) < 120000) { cb(false); return; }
        moved[n.id] = Date.now();
        stop = scan(function (d) {
            if (d.name !== n.name || d.host === n.host) { return; }
            stop();
            n.host = d.host;
            write();
            raw('POST', '/nas', form(n), function () { cb(true); });
        }, function () { cb(false); });
    }

    /* Сирий перелік: cb(err, [{name, dir, size}]) */
    function items(key, cb) {
        if (App.Usb.owns(key)) { App.Usb.folder(key, cb); return; }
        send('GET', '/list/' + url(key), null, function (err, r) { cb(err, r && r.items); });
    }

    /* Вміст папки: cb(err, {dirs: [{key, title}], files: [...]}) */
    function folder(key, cb) {
        load(key, function (err, data) {
            if (!err || err.kind !== 'network') { cb(err, data); return; }
            relocate(byId(key.split('/')[0]), function (found) { if (found) { load(key, cb); } else { cb(err); } });
        });
    }

    function load(key, cb) {
        var now = Date.now(), hit = cache[key], original = cache;
        if (hit && now - hit.time < 60000) { hit.used = now; cb(null, hit.data); return; }
        items(key, function (err, list) {
            var data = { dirs: [], files: [] }, srt;
            if (err) { cb(err); return; }
            srt = indexSubs(list);
            list.forEach(function (x) {
                var path = key + '/' + x.name, name = shown(x.name);
                if (HIDDEN.test(x.name)) { return; }
                if (x.dir) { data.dirs.push({ key: path, name: name, title: name }); return; }
                if (!VIDEO.test(x.name) || !x.size) { return; }
                data.files.push({
                    path: path, name: name.replace(/\.[^.]+$/, ''), title: name, ext: name.replace(/^.*\./, '').toUpperCase(),
                    size: x.size, subs: subsFor(x.name, key, srt)
                });
            });
            App.Name.dirs(data.dirs.map(function (d) { return d.name; })).forEach(function (n, i) {
                data.dirs[i].title = n.title;
                data.dirs[i].sub = n.sub;
                data.dirs[i].name = n.title + ' ' + n.sub;
            });
            sortNames(data.dirs);
            App.Name.files(data.files).forEach(function (n, i) {
                data.files[i].title = n.label;
                data.files[i].info = n;
                data.files[i].name = n.episode === null ? n.label : [n.title, n.season, n.episode, n.label].join(' ');
            });
            sortNames(data.files);
            if (cache === original) { remember(key, data); }
            cb(null, data);
        });
    }

    /* Поточна папка й дві сусідні. При переході звільняємо старі переліки. */
    function remember(key, data) {
        var now = Date.now(), keys;
        keys = Object.keys(cache).filter(function (k) {
            if (now - cache[k].time < 60000 && k !== key) { return true; }
            delete cache[k];
            return false;
        });
        if (keys.length >= 3) {
            keys.sort(function (a, b) { return cache[a].used - cache[b].used; });
            delete cache[keys[0]];
        }
        cache[key] = { time: now, used: now, data: data };
    }

    /* ---------- NAS і додані папки ---------- */

    /* «smb://nas/Video», «\\nas\Video» чи «nas» → адреса NAS */
    function address(s) {
        return String(s || '').replace(/\\/g, '/').replace(/^\s*(smb|cifs):/i, '').replace(/^[\s\/]+/, '').replace(/^[^\/]*@/, '').replace(/[\s\/].*$/, '');
    }

    function byId(id) { return nases.filter(function (n) { return n.id === id; })[0] || null; }

    /*
     * Перевіряє вхід і запам'ятовує його: cb(err, nas, ['Video', …]). Невдала спроба нічого не псує.
     * disk — {host, name} з пошуку, збережений NAS або {host} з адресою, яку вписала людина.
     */
    function login(disk, user, pass, cb) {
        var n = { host: address(disk.host), name: disk.name || '', user: String(user || '').trim(), pass: pass || '' };
        if (!n.host) { cb({ kind: 'address' }); return; }
        send('POST', '/nas', form({ id: 'try', host: n.host, user: n.user, pass: n.pass, check: '1' }), function (err, r) {
            var had = nases.filter(function (x) { return x.host.toLowerCase() === n.host.toLowerCase() || (n.name && x.name === n.name); })[0], top = 0;
            if (err) { cb(err); return; }
            if (had) { had.host = n.host; had.name = n.name || had.name; had.user = n.user; had.pass = n.pass; n = had; }
            else {
                nases.forEach(function (x) { top = Math.max(top, Number(x.id.slice(1))); });
                n.id = 'n' + (top + 1);
                nases.push(n);
            }
            cache = {};
            write();
            raw('POST', '/nas', form(n), function () { cb(null, n, r.shares); });
        });
    }

    function shares(id, cb) {
        var n = byId(id);
        function go(retry) {
            login(n, n.user, n.pass, function (err, nas, list) {
                if (!err || err.kind !== 'network' || !retry) { cb(err, list); return; }
                relocate(n, function (found) { if (found) { go(false); } else { cb(err); } });
            });
        }
        go(true);
    }

    function add(key, title) {
        if (folders.some(function (f) { return f.key === key; })) { return false; }
        folders.push({ key: key, title: title });
        write();
        return true;
    }

    function remove(key) {
        folders = folders.filter(function (f) { return f.key !== key; });
        write();
    }

    return {
        init: init, scan: scan, folder: folder, login: login, shares: shares, add: add, remove: remove,
        folders: function () { return folders.slice(); },
        nases: function () { return nases.slice(); },
        ofFolder: function (key) { return byId(key.split('/')[0]); },
        fileUrl: function (path) { return App.Usb.owns(path) ? App.Usb.fileUrl(path) : base + '/file/' + url(path); },
        bytes: function (path, cb) { if (App.Usb.owns(path)) { App.Usb.bytes(path, cb); return; } send('GET', '/file/' + url(path), null, cb, true); },
        /* Дописує рядки в журнал у цій папці: cb(err) */
        log: function (key, text, cb) { send('POST', '/log/' + url(key), text, cb); },
        forgetCache: function () { cache = {}; },
        restart: function () { cache = {}; if (dead && !CONFIG.BRIDGE) { tries = 0; start(); } }
    };
}());
