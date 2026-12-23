/*
 * Флешки, вставлені в телевізор. Папки читає сам телевізор (tizen.filesystem), плеєр грає файл прямо з флешки.
 * Літера sda чи sdb залежить від того, яку флешку телевізор побачив першою, тому впізнаємо флешку за файлом
 * «.device_info_<номер>» у її корені (схоже, його кладе сам телевізор). На флешку нічого не пишемо.
 */
App.Usb = (function () {
    var PREFIX = 'usb-', MARK = /^\.device_info_([\w-]+)$/, POLL = 3000, WAIT = 20000;
    var drives = {}, mounted = [], tries = {}, waiting = [], later = [], left = 0, asking = false, stale = false, known = '', changed = null;

    function api() { return window.tizen && window.tizen.filesystem; }

    /* Телевізор інколи не відповідає зовсім, тому кожен запит має строк. */
    function ask(run, cb) {
        var done = false, timer = setTimeout(function () { end({ kind: 'usb' }); }, WAIT);
        function end(err, data) {
            if (done) { return; }
            done = true;
            clearTimeout(timer);
            cb(err, data);
        }
        try { run(function (data) { end(null, data); }, function () { end({ kind: 'usb' }); }); } catch (e) { end({ kind: 'usb' }); }
    }

    function open(way, cb) { ask(function (ok, no) { api().resolve(way, ok, no, 'r'); }, cb); }

    function read(way, cb) {
        open(way, function (err, dir) {
            if (err) { cb(err); return; }
            ask(function (ok, no) { dir.listFiles(ok, no); }, function (e, files) {
                var out = [];
                if (e) { cb(e); return; }
                files.forEach(function (f) {
                    /* зіпсований запис не має ховати решту папки */
                    try { if (f.name) { out.push(f.isDirectory ? { name: f.name, dir: true, size: 0 } : { name: f.name, size: f.fileSize }); } } catch (bad) { /* пропускаємо */ }
                });
                cb(null, out, dir);
            });
        });
    }

    /* ---------- Які флешки вставлено ---------- */

    function init(cb) {
        changed = cb;
        if (!api()) { return; }
        scan();
        setInterval(function () {
            /* під час перегляду не чіпаємо; потім перевіряємо наново, бо флешку могли поміняти */
            if (document.hidden || document.body.className === 'playing') { stale = true; return; }
            scan();
        }, POLL);
    }

    function scan() {
        if (asking || left) { return; }
        asking = true;
        ask(function (ok, no) { api().listStorages(ok, no); }, function (err, list) {
            var now, again = stale;
            asking = false;
            if (!err) {
                stale = false;
                now = list.filter(function (s) { return s.type === 'EXTERNAL' && s.state === 'MOUNTED'; }).map(function (s) { return s.label; }).sort();
                mounted.forEach(function (l) { if (now.indexOf(l) < 0) { delete drives[l]; delete tries[l]; } });
                mounted = now;
                now = now.filter(function (l) { return again || (!drives[l] && (tries[l] || 0) < 5); });
                left = now.length;
                now.forEach(look);
                if (!left) { report(); }
            }
            settle();
            if (!left) { flush(); }
        });
    }

    function look(label) {
        read(label, function (err, items, dir) {
            var id = label, key;
            function done() { if (!--left) { report(); flush(); } }
            if (err || mounted.indexOf(label) < 0) { tries[label] = (tries[label] || 0) + 1; delete drives[label]; done(); return; }
            items.forEach(function (f) { var m = MARK.exec(f.name); if (m) { id = m[1]; } });
            key = PREFIX + id;
            drives[label] = { key: key, label: label, uri: dir.toURI().replace(/\/$/, ''), sub: '' };
            App.Nas.folder(key, function (e, data) {
                if (!e && drives[label]) { drives[label].sub = [data.dirs.length ? 'Папок: ' + data.dirs.length : '', 'Відео: ' + data.files.length].filter(Boolean).join('  ·  '); }
                done();
            });
        });
    }

    function report() {
        var now = JSON.stringify(list());
        if (now === known) { return; }
        known = now;
        App.Nas.forgetCache();
        if (changed) { changed(); }
    }

    function settle() {
        var all = waiting;
        waiting = null;
        if (all) { all.forEach(function (fn) { fn(); }); }
    }

    /* fn виконається, коли стане відомо, чи є флешки. */
    function whenKnown(fn) {
        if (!api() || !waiting) { fn(); return; }
        waiting.push(fn);
        setTimeout(settle, 2500);
    }

    function flush() {
        var all = later;
        later = [];
        all.forEach(function (fn) { fn(); });
    }

    function list() {
        var all = Object.keys(drives).map(function (l) { return drives[l]; }).sort(function (a, b) { return a.key < b.key ? -1 : 1; });
        return all.map(function (d, i) { return { key: d.key, title: 'Флешка' + (all.length > 1 ? ' ' + (i + 1) : ''), sub: d.sub, uri: d.uri }; });
    }

    /* ---------- Файли ---------- */

    function owns(key) { return key.indexOf(PREFIX) === 0; }

    /* «usb-<номер>/Папка/Файл» → { drive, rest: '/Папка/Файл' } або null */
    function find(key) {
        var cut = (key + '/').indexOf('/'), l;
        for (l in drives) { if (drives.hasOwnProperty(l) && drives[l].key === key.slice(0, cut)) { return { drive: drives[l], rest: key.slice(cut) }; } }
        return null;
    }

    function folder(key, cb) {
        var at = find(key);
        /* щойно після запуску флешки ще читаються */
        if (!at && api() && (waiting || left)) { later.push(function () { folder(key, cb); }); return; }
        if (!at) { cb({ kind: 'usb' }); return; }
        read(at.drive.label + at.rest, cb);
    }

    /* AVPlay відкриває адресу файлу лише без %-кодування, зі знаками «#», «%» і «?» у назві теж. */
    function fileUrl(path) {
        var at = find(path);
        return at ? at.drive.uri + at.rest : 'file:///';
    }

    function bytes(path, cb) {
        var at = find(path);
        if (!at) { cb({ kind: 'usb' }); return; }
        open(at.drive.label + at.rest, function (err, file) {
            if (err) { cb(err); return; }
            ask(function (ok, no) { file.openStream('r', ok, no); }, function (e, stream) {
                var data = null;
                if (e) { cb(e); return; }
                try { data = new Uint8Array(stream.readBytes(file.fileSize)).buffer; } catch (bad) { /* нижче */ }
                try { stream.close(); } catch (bad2) { /* нічого */ }
                cb(data ? null : { kind: 'usb' }, data);
            });
        });
    }

    return {
        init: init, whenKnown: whenKnown, drives: list, owns: owns, folder: folder, fileUrl: fileUrl, bytes: bytes,
        any: function () { return mounted.length > 0; },
        reading: function () { return left > 0; }
    };
}());
