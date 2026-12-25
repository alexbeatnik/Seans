/*
 * Історія перегляду за правилами «Здибанки» (server/src/watch.js): переглянуто від 95 %, перші 5 секунд
 * не рахуються, позначка «переглянуто» тримається 30 днів. Лежить у пам'яті апки, на NAS нічого не пишемо.
 */
App.History = (function () {
    var PREFIX = 'hc.w.', MIN = 5000, SEEN = 30 * 86400000, LIMIT = 1500, rows = {};

    function init() {
        var i, k, r, all = [];
        rows = {};
        try {
            for (i = 0; i < localStorage.length; i++) {
                k = localStorage.key(i);
                if (k.indexOf(PREFIX) === 0) {
                    try { r = JSON.parse(localStorage.getItem(k)); } catch (bad) { continue; }
                    if (!r || !Array.isArray(r.crumbs) || !r.crumbs.length ||
                            !r.crumbs.every(function (c) { return c && typeof c.key === 'string'; })) { continue; }
                    if (r.next && typeof r.next.path !== 'string') { r.next = null; }
                    r.path = k.slice(PREFIX.length);
                    rows[r.path] = r;
                    all.push(r);
                }
            }
            all.sort(function (a, b) { return b.at - a.at; });
            for (i = LIMIT; i < all.length; i++) { drop(all[i].path); }
        } catch (e) { /* пошкоджений запис чи недоступне сховище */ }
    }

    function drop(path) {
        delete rows[path];
        try { localStorage.removeItem(PREFIX + path); } catch (e) { /* нічого */ }
    }

    function write(r) {
        rows[r.path] = r;
        try {
            localStorage.setItem(PREFIX + r.path, JSON.stringify({
                title: r.title, info: r.info, crumbs: r.crumbs, position: r.position,
                duration: r.duration, done: r.done, next: r.next, at: r.at
            }));
        } catch (e) { /* сховище повне: до закриття апки історія є в пам'яті */ }
    }

    function finished(position, duration) { return duration > 0 && position / duration >= 0.95; }
    function seen(r) { return !!r && r.done && r.at > Date.now() - SEEN; }
    function ref(f) { return f ? { path: f.path, title: f.title, info: f.info } : null; }

    /* { position, duration, done, seen } або null */
    function of(file) {
        var r = rows[file.path];
        return r ? { position: r.position, duration: r.duration, done: r.done, seen: seen(r) } : null;
    }

    function save(file, crumbs, position, duration, next) {
        var had = rows[file.path], done = finished(position, duration);
        if (!had && !done && position < MIN) { return null; }
        write({
            path: file.path, title: file.title, info: file.info, crumbs: crumbs, position: Math.floor(position),
            duration: Math.floor(duration), done: done, next: ref(next) || (had && had.next) || null, at: Date.now()
        });
        return rows[file.path];
    }

    function forget(path) {
        var k;
        drop(path);
        for (k in rows) {
            if (rows.hasOwnProperty(k) && rows[k].next && rows[k].next.path === path) { rows[k].next = null; write(rows[k]); }
        }
    }

    function any() {
        var k;
        for (k in rows) { if (rows.hasOwnProperty(k)) { return true; } }
        return false;
    }

    /* Стирає лише записи перегляду: вхід, папки й вибір звуку та субтитрів лежать під іншими ключами. */
    function clear() {
        var i, k, keys = [];
        rows = {};
        try {
            for (i = 0; i < localStorage.length; i++) {
                k = localStorage.key(i);
                if (k.indexOf(PREFIX) === 0) { keys.push(k); }
            }
            keys.forEach(function (key) { localStorage.removeItem(key); });
        } catch (e) { /* сховище недоступне: історії в ньому й немає */ }
    }

    function recent() {
        var all = [], k;
        for (k in rows) { if (rows.hasOwnProperty(k)) { all.push(rows[k]); } }
        return all.sort(function (a, b) { return b.at - a.at; });
    }

    function item(file, crumbs, row, after, entry) {
        var started = !!row && !row.done;
        return {
            path: file.path, title: file.title, info: file.info || App.Name.file(file.path), crumbs: crumbs, entry: entry,
            position: started ? row.position : 0, duration: started ? row.duration : 0, after: after || ''
        };
    }

    /*
     * «Продовжити перегляд»: недодивлене й наступне в папці після переглянутого, нові спершу. Від серіалу лише
     * остання серія. З key — тільки те, що лежить у цій папці чи у вкладених.
     */
    function continueList(limit, key) {
        var all = recent(), out = [], used = {}, it, show, tops = App.Nas.folders().concat(App.Usb.drives()).map(function (d) { return d.key; }), i, r, f;
        for (i = 0; i < all.length && out.length < limit; i++) {
            r = all[i];
            f = r.done ? r.next : r;
            /* папку прибрали з апки чи витягли флешку: історія чекає, доки вони з'являться знову */
            if (!f || used[f.path] || (r.done && rows[f.path]) || tops.indexOf(r.crumbs[0].key) < 0) { continue; }
            if (key && !r.crumbs.some(function (c) { return c.key === key; })) { continue; }
            used[f.path] = true;
            it = item(f, r.crumbs, r, r.done ? r.title : '', r.path);
            show = r.crumbs[r.crumbs.length - 1].key + '\n' + it.info.title;
            if (it.info.episode !== null && used[show]) { continue; }
            used[show] = true;
            out.push(it);
        }
        return out;
    }

    /* «Сезон 1» і «Сезон 2» або «Show.S01.WEB» і «Show.S02.BDRip» */
    function sameShow(a, b) {
        var x, y;
        a = a.split('/').pop();
        b = b.split('/').pop();
        x = App.Name.dir(a);
        y = App.Name.dir(b);
        return (x.season && y.season && x.show.toLowerCase() === y.show.toLowerCase()) || a.replace(/\d+/g, '#').toLowerCase() === b.replace(/\d+/g, '#').toLowerCase();
    }

    /* Файл після path: наступний у папці, а після останнього перший у папці наступного сезону. */
    function fileAfter(path, crumbs, top, cb) {
        var dir = crumbs[crumbs.length - 1], parent = crumbs[crumbs.length - 2];
        App.Nas.folder(dir.key, function (err, data) {
            var i, at = -1;
            if (err) { cb(null); return; }
            for (i = 0; i < data.files.length; i++) { if (data.files[i].path === path) { at = i; break; } }
            if (at < 0) { cb(null); return; }
            if (top) {
                while (data.files[at + 1] && seen(rows[data.files[at + 1].path])) { at++; }
            }
            if (data.files[at + 1]) { cb(data.files[at + 1], crumbs); return; }
            if (!parent || dir.key === top) { cb(null); return; }
            App.Nas.folder(parent.key, function (e, up) {
                var same, j, season = null;
                if (e) { cb(null); return; }
                same = up.dirs.filter(function (d) { return sameShow(d.key, dir.key); });
                for (j = 0; j < same.length; j++) { if (same[j].key === dir.key) { season = same[j + 1]; } }
                if (!season) { cb(null); return; }
                App.Nas.folder(season.key, function (e2, s) {
                    cb(e2 ? null : s.files[0] || null, crumbs.slice(0, -1).concat([season]));
                });
            });
        });
    }

    /* «Продовжити дивитися» в папці: серія, на якій зупинилися в ній чи у вкладених, або наступна після переглянутої. */
    function continueIn(key, cb) {
        var first = null, been = {}, k, r;
        function matches(c) { return c.key === key; }
        for (k in rows) {
            if (!rows.hasOwnProperty(k)) { continue; }
            r = rows[k];
            if ((!first || r.at > first.at) && r.crumbs.some(matches)) { first = r; }
        }
        function step(file, crumbs, row, after) {
            if (!row || !row.done || (row !== first && !seen(row))) { cb(item(file, crumbs, row, after)); return; }
            been[file.path] = true;
            fileAfter(file.path, crumbs, key, function (next, where) {
                if (!next || been[next.path]) { cb(null); return; }
                step(next, where, rows[next.path], file.title);
            });
        }
        if (!first) { cb(null); return; }
        step(first, first.crumbs, first, '');
    }

    return { init: init, of: of, save: save, forget: forget, any: any, clear: clear, continueList: continueList, continueIn: continueIn, fileAfter: fileAfter };
}());
