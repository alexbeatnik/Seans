/* Мови доріжок: код із файлу чи з імені субтитрів → один код і назва. */
App.Lang = (function () {
    var L = [['ukr', 'Українська', /^(uk|ukr|ua|укр)/i], ['eng', 'Англійська', /^(en|eng|англ)/i], ['rus', 'Російська', /^(ru|rus|рус|рос)/i],
        ['pol', 'Польська', /^(pl|pol)/i], ['kor', 'Корейська', /^(ko|kor)/i], ['jpn', 'Японська', /^(ja|jp)/i], ['spa', 'Іспанська', /^(es|spa)/i],
        ['fra', 'Французька', /^(fr|fre)/i], ['deu', 'Німецька', /^(de|ger)/i], ['ita', 'Італійська', /^(it)/i], ['zho', 'Китайська', /^(zh|chi)/i]];
    function find(s) { return L.filter(function (l) { return l[2].test(s || ''); })[0]; }
    return {
        code: function (s) { var l = find(s); return l ? l[0] : '?'; },
        name: function (s) { var l = find(s); return l ? l[1] : ''; }
    };
}());

/* Розбір .srt. Старі релізи часто мають кодування Windows-1251, а TextDecoder на Tizen 2.3 немає. */
App.Subs = (function () {
    var CP1251 = '\u0402\u0403\u201A\u0453\u201E\u2026\u2020\u2021\u20AC\u2030\u0409\u2039\u040A\u040C\u040B\u040F' +
        '\u0452\u2018\u2019\u201C\u201D\u2022\u2013\u2014\uFFFD\u2122\u0459\u203A\u045A\u045C\u045B\u045F' +
        '\u00A0\u040E\u045E\u0408\u00A4\u0490\u00A6\u00A7\u0401\u00A9\u0404\u00AB\u00AC\u00AD\u00AE\u0407' +
        '\u00B0\u00B1\u0406\u0456\u0491\u00B5\u00B6\u00B7\u0451\u2116\u0454\u00BB\u0458\u0405\u0455\u0457';

    function binary(bytes) {
        var out = [], i, step = 8192;
        for (i = 0; i < bytes.length; i += step) {
            out.push(String.fromCharCode.apply(null, Array.prototype.slice.call(bytes, i, i + step)));
        }
        return out.join('');
    }

    function decode(buffer) {
        var b = new Uint8Array(buffer), i, out;
        if (b.length > 1 && ((b[0] === 0xFF && b[1] === 0xFE) || (b[0] === 0xFE && b[1] === 0xFF))) {
            out = [];
            for (i = 2; i + 1 < b.length; i += 2) {
                out.push(String.fromCharCode(b[0] === 0xFF ? b[i] | (b[i + 1] << 8) : (b[i] << 8) | b[i + 1]));
            }
            return out.join('');
        }
        var bin = binary(b);
        try {
            return decodeURIComponent(escape(bin)).replace(/^\uFEFF/, '');
        } catch (e) {
            return bin.replace(/[\x80-\xFF]/g, function (c) {
                var n = c.charCodeAt(0);
                return n >= 0xC0 ? String.fromCharCode(0x410 + n - 0xC0) : CP1251.charAt(n - 0x80);
            });
        }
    }

    function stamp(s) {
        var m = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(s);
        return m ? ((+m[1]) * 3600 + (+m[2]) * 60 + (+m[3])) * 1000 + (+(m[4] + '00').slice(0, 3)) : -1;
    }

    function plain(s) {
        return String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '').replace(/\{\\[^}]*\}/g, '')
            .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    }

    function parse(text) {
        var cues = [], blocks = text.replace(/\r\n?/g, '\n').split(/\n\s*\n/), i, j, lines, t, a, b;
        for (i = 0; i < blocks.length; i++) {
            lines = blocks[i].split('\n');
            for (j = 0; j < lines.length && lines[j].indexOf('-->') < 0; j++) { /* шукаємо рядок із часом */ }
            if (j === lines.length) { continue; }
            t = lines[j].split('-->');
            a = stamp(t[0]);
            b = stamp(t[1]);
            if (a >= 0 && b > a) { cues.push({ from: a, to: b, text: plain(lines.slice(j + 1).join('\n')) }); }
        }
        cues.sort(function (x, y) { return x.from - y.from; });
        return cues;
    }

    function at(cues, ms) {
        var lo = 0, hi = cues.length - 1, mid, found = -1, i, out = [];
        while (lo <= hi) {
            mid = (lo + hi) >> 1;
            if (cues[mid].from <= ms) { found = mid; lo = mid + 1; } else { hi = mid - 1; }
        }
        for (i = Math.max(0, found - 3); i <= found; i++) {
            if (cues[i].to > ms) { out.push(cues[i].text); }
        }
        return out.join('\n');
    }

    return { decode: decode, parse: parse, at: at, plain: plain };
}());
