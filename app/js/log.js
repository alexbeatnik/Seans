/*
 * Журнал, щоб шукати збої: файл seans.log у папці, яка відкривається під час запуску, або в першій доданій.
 * Більшим за мегабайт не стає: модуль прибирає старіші записи. Лише для мережевого диска: на флешку нічого не пишемо.
 */
App.Log = (function () {
    var lines = [], timer = null, busy = false, off = false;

    function now() {
        var t;
        try { t = tizen.time.getCurrentDateTime(); } catch (e) { t = null; }
        if (!t || !t.getFullYear) { t = new Date(); }
        /* TZDate рахує місяці з нуля, як і Date */
        return t.getFullYear() + '-' + App.two(t.getMonth() + 1) + '-' + App.two(t.getDate()) + ' ' + [t.getHours(), t.getMinutes(), t.getSeconds()].map(App.two).join(':');
    }

    function where() {
        var way = App.startDir(), list = App.Nas.folders();
        if (way && !App.Usb.owns(way[0].key)) { return way[way.length - 1].key; }
        return list.length ? list[0].key : '';
    }

    function later(ms) { if (!timer) { timer = setTimeout(flush, ms); } }

    /* Диск не відповів: рядки чекають. Писати туди не можна: не наполягаємо до наступного запуску. */
    function flush() {
        var key = where(), n, size = 0;
        clearTimeout(timer);
        timer = null;
        if (busy || !key || !lines.length) { return; }
        for (n = 0; n < lines.length && size < 6000; n++) { size += lines[n].length; }
        busy = true;
        App.Nas.log(key, lines.slice(0, n).join('\n') + '\n', function (err) {
            busy = false;
            if (err && (err.kind === 'network' || err.kind === 'other')) { later(30000); return; }
            if (err) { off = true; lines = []; return; }
            lines.splice(0, n);
            if (lines.length) { later(1000); }
        });
    }

    function add(text) {
        if (off) { return; }
        lines.push(now() + '  ' + String(text).slice(0, 300));
        if (lines.length > 300 && !busy) { lines.shift(); }
        later(4000);
    }

    return { add: add, flush: flush };
}());
