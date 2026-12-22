/*
 * Людські назви з імен файлів: серіал, сезон, серія, рік — без технічних подробиць релізу.
 * Коли ім'я незрозуміле, лишається таким, як є. Самі файли на диску не змінюються.
 */
App.Name = (function () {
    var L = 'a-z0-9а-яёіїєґ', END = '(?![' + L + '])', START = '(^|[^' + L + '])';
    var JUNK = new RegExp(START + '(\\d{3,4}[pi]|\\d{3,4}x\\d{3,4}|480x|4k|uhd|web-?dl(rip)?|web-?rip|(d|uhd)?bd-?(rip|remux)|blu-?ray|(d|hd|uhd|dtheater|cam|tv|sat|vhs)-?rip|hdtv|dvd-?(rip|scr|[59])|hdrezka|xvid|divx|[xh][ .]?26[45]|hevc|avc|aac|ac3|dts|ddp?[25]|flac|remux|repack|unrated|imax|open matte|ukr|eng|rus|\\d+x(ukr|eng|rus)|[0-9., ]+gb|hurtom|lostfilm)' + END, 'i');
    var LOUD = new RegExp('(^|[^A-Za-z0-9])(MVO|DVO|AVO|DUB|DUAL|TRIPLE|AMZN|NF|WEB|BD|VHS|NTSC|TV)(?![A-Za-z0-9])');
    var YEAR = '(?:19\\d\\d|20[0-3]\\d)', RANGE = YEAR + '(?:[ ,–-]+' + YEAR + ')*';
    var SEASON = [
        new RegExp(START + '(?:season|сезони?|сезон)[ .]?(\\d{1,2})(?:[ ]?[-–][ ]?(\\d{1,2}))?' + END, 'i'),
        new RegExp(START + '(\\d{1,2})(?:[ ]?[-–][ ]?(\\d{1,2}))?[ -]*(?:й |й)?(?:season|сезони?|сезон)' + END, 'i'),
        new RegExp(START + 's(\\d{1,2})()' + END, 'i')
    ];
    /* сезон і серія, далі лише серія */
    var BOTH = [new RegExp(START + 's(\\d{1,2})[ .]?e(\\d{1,3})' + END, 'i'), new RegExp(START + '(\\d{1,2})x(\\d{2})' + END, 'i'), new RegExp(START + '(\\d)acv(\\d{2})' + END, 'i')];
    var ONE = [
        new RegExp(START + '(?:episode|ep|e|серия|серія|seriya)[ .]*(\\d{1,3})' + END, 'i'),
        new RegExp(START + '(\\d{1,3})[ .-]*(?:я )?(?:серия|серія|seriya|episode)' + END, 'i'),
        /()[\[(](\d{1,3})[ ]?(?:of|из|з|[ \/])[ ]?\d{1,3}[\])]/i, /()\[(\d{1,3})\]/
    ];

    function squeeze(s) { return s.replace(/[\s_]+/g, ' ').replace(/^[\s.,;:–—-]+|[\s,;:–—\[(-]+$/g, '').replace(/([^.])\.$/, '$1'); }
    function upper(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
    function many(s, c) { return s.split(c).length - 1; }

    /* де починаються технічні подробиці; all — різати навіть тоді, коли перед ними порожньо */
    function cut(s, all) {
        var at = s.length, m, i, list = [JUNK, LOUD, /()\[[^\]]*\]?/, new RegExp('()\\((?:[^)]*,[^)]*|[^)]*\\d{3,4}[pi][^)]*)\\)?')];
        for (i = 0; i < list.length; i++) {
            m = list[i].exec(s);
            if (m && m.index < at && (all || squeeze(s.slice(0, m.index)))) { at = m.index; }
        }
        return s.slice(0, at);
    }

    /* рік у дужках або перед технічними подробицями: { text, year } */
    function year(s) {
        var m = new RegExp('\\((' + RANGE + ')\\)').exec(s), all, last;
        if (!m) { m = new RegExp('(?:^|[^' + L + '])(' + RANGE + ')(?=[^' + L + ']*$)', 'i').exec(cut(s).replace(/[ .]D[ .]*$/, '')); }
        if (!m || !squeeze(s.slice(0, m.index))) { return { text: s, year: '' }; }
        all = m[1].match(/\d{4}/g);
        last = all[all.length - 1];
        return { text: s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length), year: all[0] === last ? last : all[0] + '–' + last };
    }

    /* { show, name, season, seasons, episode, part, year } */
    function parse(raw) {
        var s = raw.replace(/_/g, ' ').replace(/^\s*(\[[^\]]*\]\s*)+(?=\S)/, ''), out = { show: '', name: '', season: 0, seasons: '', episode: null, part: 0, year: '' }, m, i, y, before, after = '';
        m = /^(?:VID|IMG|MOV|PXL)[ -]?(\d{4})(\d\d)(\d\d)[ -]?(\d\d)(\d\d)/i.exec(s);
        if (m) { out.show = 'Відео ' + m[3] + '.' + m[2] + '.' + m[1] + ', ' + m[4] + ':' + m[5]; return out; }
        if (many(s, '.') > 1 && many(s, '.') > many(s, ' ')) { s = s.replace(/\./g, ' '); }
        /* крапка між словами — це пробіл, а після цифри чи перед пробілом лишається */
        s = s.replace(/([^\s\d.])\.(?=[^\s.])/g, '$1 ');
        s = s.replace(/\s+/g, ' ');
        before = s;
        for (i = 0; i < BOTH.length && out.episode === null; i++) {
            m = BOTH[i].exec(s);
            if (m) { out.season = Number(m[2]); out.episode = Number(m[3]); before = s.slice(0, m.index); after = s.slice(m.index + m[0].length); }
        }
        for (i = 0; i < SEASON.length && out.episode === null && !out.season; i++) {
            m = SEASON[i].exec(s);
            if (!m) { continue; }
            out.season = Number(m[2]);
            if (m[3]) { out.seasons = out.season + '–' + Number(m[3]); }
            before = s.slice(0, m.index);
        }
        for (i = 0; i < ONE.length && out.episode === null; i++) {
            m = ONE[i].exec(s);
            if (!m) { continue; }
            out.episode = Number(m[2]);
            if (m.index < before.length) { before = s.slice(0, m.index); }
            after = s.slice(m.index + m[0].length);
        }
        y = year(before);
        if (!y.year && before !== s) { out.year = year(s).year; } else { out.year = y.year; }
        out.show = squeeze(cut(y.text)).replace(/ D$/, '');
        m = /^(.*\S) - (\d{2,3})$/.exec(out.show);
        if (m && out.episode === null) { out.episode = Number(m[2]); out.show = squeeze(m[1]); }
        if (out.episode === null) {
            m = new RegExp(START + '(?:p|part|cd|часть|частина)[ .]?(\\d)' + END, 'i').exec(s);
            if (m) { out.part = Number(m[2]); if (m.index < y.text.length) { out.show = squeeze(out.show.replace(m[0], '')); } }
        }
        else {
            out.name = title(after);
        }
        out.show = upper(out.show);
        out.name = upper(out.name);
        return out;
    }

    /* назва серії після її номера */
    function title(s) {
        var t = squeeze(cut(' ' + s.replace(new RegExp('\\(' + RANGE + '\\)', 'g'), ''), true)).replace(/^[«"](.*)[»"]$/, '$1');
        t = squeeze(t.replace(new RegExp(' ' + YEAR + '$'), ''));
        return /^[\d\s]*$|^(episode|серия|серія) \d+$/i.test(t) || t.length < 3 ? '' : t;
    }

    function last(path) { return path.split('/').pop(); }

    function seasonText(p) { return p.seasons ? 'Сезони ' + p.seasons : 'Сезон ' + p.season; }

    /* Папка: { title, sub, show, season } */
    function dir(raw) {
        var p = parse(raw), t = p.show, sub = [];
        if (p.season) { if (t) { sub.push(seasonText(p)); } else { t = seasonText(p); } }
        if (p.year) { sub.push(p.year); }
        return { title: t.length > 1 ? t : raw, sub: t.length > 1 ? sub.join(' · ') : '', show: p.show, season: p.season };
    }

    /* Серіал із назви папки, коли в імені файлу його немає. «Сезон 3», «TV2» пропускаємо. */
    function fromDirs(path, p) {
        var up = path.split('/').slice(2, -1), d, i;
        for (i = up.length - 1; i >= 0; i--) {
            d = parse(up[i]);
            if (!p.season && d.season && !d.seasons) { p.season = d.season; }
            if (d.show && !/^(tv|тв)\s?[\d.]+$/i.test(d.show)) { return d.show; }
        }
        return '';
    }

    /* Файл: title — назва без папки, sub — сезон, серія або рік, label — назва всередині папки. */
    function finish(path, raw, p) {
        var ep = p.episode !== null, show = p.show, title, sub = [];
        if (ep) {
            title = fromDirs(path, p);
            show = show || title;
            sub.push((p.season ? 'Сезон ' + p.season + ', серія ' : 'Серія ') + p.episode);
            if (p.name) { sub.push(p.name); }
        } else {
            if (p.part) { sub.push('Частина ' + p.part); }
            if (p.year) { sub.push(p.year); }
        }
        if (show.length < 2 && !ep) { show = raw; }
        return {
            title: show || 'Серія ' + p.episode, sub: sub.join(' · '), episode: p.episode, season: p.season, year: p.year,
            label: ep ? (p.name ? p.episode + '. ' + p.name : 'Серія ' + p.episode) : show + (p.part ? ', частина ' + p.part : '')
        };
    }

    function stem(path) { return last(path).replace(/\.[^.]+$/, ''); }

    /* Усі файли папки разом: [{ path, name }]. Сусіди підказують, що число в назві є номером серії. */
    function files(list) {
        var parsed = list.map(function (f) { return parse(f.name); }), head = {}, tail = {}, used = {}, twins = {}, out;
        function number(p, n) {
            var m = /^(\d{1,3})(?:[. ]+(.*))?$/.exec(squeeze(list[n].name.replace(/_/g, ' ')));
            if (p.episode !== null) { return null; }
            if (m) { return { group: '', to: head, episode: Number(m[1]), show: '', name: title(m[2] || '') }; }
            /* рік є у фільмів: число в кінці їхньої назви не номер серії */
            m = p.year ? null : /^(.*\S) (\d{1,3})$/.exec(p.show);
            return m ? { group: m[1], to: tail, episode: Number(m[2]), show: squeeze(m[1]), name: '' } : null;
        }
        var found = parsed.map(function (p, n) {
            var f = number(p, n);
            if (f) { f.to[f.group] = (f.to[f.group] || 0) + 1; }
            return f;
        });
        parsed.forEach(function (p, n) {
            var f = found[n];
            if (f && f.to[f.group] > 2) { p.episode = f.episode; p.show = f.show; p.name = upper(f.name); p.part = 0; }
            twins['.' + p.name] = (twins['.' + p.name] || 0) + 1;
        });
        out = parsed.map(function (p, n) {
            /* та сама «назва» в кількох серій — це підпис релізу */
            if (twins['.' + p.name] > 2) { p.name = ''; }
            return finish(list[n].path, list[n].name, p);
        });
        /* однакові назви розрізняємо сезоном, а як не допомогло, повним іменем */
        function same(fix) {
            used = {};
            out.forEach(function (o) { used[o.label] = (used[o.label] || 0) + 1; });
            out.forEach(function (o, n) { if (used[o.label] > 1) { o.label = fix(o, list[n].name); } });
        }
        same(function (o, name) { return o.season ? o.sub : (o.year ? o.label + ' (' + o.year + ')' : name); });
        same(function (o, name) { return name; });
        return out;
    }

    function dirs(names) {
        var out = names.map(dir), used = {};
        out.forEach(function (o) { var k = o.title + '|' + o.sub; used[k] = (used[k] || 0) + 1; });
        return out.map(function (o, n) {
            return used[o.title + '|' + o.sub] > 1 ? { title: names[n], sub: '', show: o.show, season: o.season } : o;
        });
    }

    return {
        files: files, dirs: dirs, dir: dir,
        file: function (path) { return files([{ path: path, name: stem(path) }])[0]; }
    };
}());
