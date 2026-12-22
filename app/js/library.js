/* Екран «Диск»: папки, картки відео, «Продовжити перегляд» і «Продовжити дивитися». */
App.Library = (function () {
    var WIDTH = 1760, VIEW = 950, THUMB_W = 419, CARD_H = 342, FILM_H = 300, HERO_H = 270, DIR_H = 118;

    function place(e, x, y, w, h) {
        e.style.left = x + 'px';
        e.style.top = y + 'px';
        e.style.width = w + 'px';
        e.style.height = h + 'px';
    }

    function move(e, x, y) {
        e.style.webkitTransform = e.style.transform = 'translate3d(' + (-x) + 'px,' + (-y) + 'px,0)';
    }

    function size(b) {
        if (!b) { return ''; }
        return b > 1e9 ? (b / 1073741824).toFixed(1).replace('.', ',') + ' ГБ' : Math.max(1, Math.round(b / 1048576)) + ' МБ';
    }

    function badge(icon, text, cls) {
        var b = App.el('span', 'badge' + (cls ? ' ' + cls : ''));
        b.appendChild(App.icon(icon, 20));
        b.appendChild(document.createTextNode(text));
        return b;
    }

    function line(position, duration) {
        var p = App.el('span', 'line'), i = App.el('i');
        i.style.width = (duration ? Math.min(100, Math.round(position / duration * 100)) : 0) + '%';
        p.appendChild(i);
        return p;
    }

    /* На обкладинці фільму вже є назва, тож під нею лише подробиці. */
    function card(node, info, title, meta, mark, seen) {
        var pic = App.cover(info);
        if (seen) { node.classList.add('seen'); }
        if (mark) { pic.appendChild(mark); }
        node.appendChild(pic);
        if (info.episode !== null) { node.appendChild(App.el('span', 'card_title', title)); }
        node.appendChild(App.el('span', 'card_meta', meta));
    }

    function left(it) { return 'залишилося ' + App.minutes(it.duration - it.position); }

    /* Те, на чому зупинилися: велика картка на головній і нижча в папці. */
    function resume(n, it, low) {
        var t = App.el('span', 'bar_text'), b = App.el('span', 'bar_btn'), p;
        n.className += low ? ' bar' : ' bar hero';
        n.appendChild(App.cover(it.info, true));
        t.appendChild(App.el('b', '', it.info.title));
        t.appendChild(App.el('small', '', [it.info.sub, low && it.position ? left(it) : ''].filter(Boolean).join(' · ') || (it.after ? 'Далі в папці' : '')));
        if (it.position) {
            p = App.el('span', 'bar_line');
            p.appendChild(line(it.position, it.duration));
            if (!low) { p.appendChild(App.el('span', 'bar_left', left(it))); }
            t.appendChild(p);
        }
        b.appendChild(App.icon('play', 30));
        b.appendChild(document.createTextNode(it.position ? 'Продовжити' : (it.after ? 'Наступна серія' : 'Дивитися')));
        n.appendChild(t);
        n.appendChild(b);
    }

    function Screen(crumbs, root) {
        this.crumbs = crumbs;
        this.root = root || 'Сеанс';
        this.el = App.el('div', 'page');
        this.head = App.el('div', 'crumbs');
        this.view = App.el('div', 'view');
        this.inner = App.el('div', 'inner');
        this.hint = App.el('div', 'hint');
        this.view.appendChild(this.inner);
        this.el.appendChild(this.head);
        this.el.appendChild(this.view);
        this.el.appendChild(this.hint);
        this.sections = [];
        this.s = this.i = 0;
        this.drawCrumbs();
    }

    Screen.prototype.drawCrumbs = function () {
        var self = this, all = [{ title: this.root }].concat(this.crumbs);
        if (all.length === 1 && this.root === 'Сеанс') {
            this.head.className += ' brand';
            this.head.appendChild(App.el('span', 'logo'));
            this.head.lastChild.appendChild(App.icon('play', 30));
        }
        all.forEach(function (c, n) {
            if (n) { self.head.appendChild(App.el('span', 'sep', '›')); }
            self.head.appendChild(App.el(n === all.length - 1 ? 'b' : 'span', '', c.title));
        });
    };

    Screen.prototype.show = function () { this.load(); };

    Screen.prototype.fail = function (err) {
        var self = this, key = this.crumbs[0].key, again = { text: 'Спробувати ще раз', go: function () { App.Nas.restart(); self.load(); } };
        this.reset();
        this.note(App.problem(err));
        this.buttons(err.kind !== 'auth' && err.kind !== 'denied' ? [again] : [{ text: 'Ввести логін і пароль', go: function () {
            App.push(App.loginScreen(App.Nas.ofFolder(key), App.pop));
        } }, again]);
        this.done();
    };

    Screen.prototype.buttons = function (list) {
        this.add({ cols: list.length, w: 460, h: 84, items: list.map(function (b) {
            return { id: 'b:' + b.text, fill: function (n) { n.className += ' btn'; n.appendChild(document.createTextNode(b.text)); }, go: b.go };
        }) });
    };

    /* Сітка папок: [{ id, dir: { title }, icon, go, red, hint }] */
    Screen.prototype.dirs = function (list) {
        this.add({ cols: 4, w: THUMB_W, h: DIR_H, items: list.map(function (it) {
            it.fill = function (n) {
                n.className += ' dir';
                n.appendChild(App.icon(it.icon, 40));
                n.appendChild(App.el('b', it.dir.sub ? '' : 'alone', it.dir.title));
                if (it.dir.sub) { n.appendChild(App.el('small', '', it.dir.sub)); }
            };
            return it;
        }) });
    };

    Screen.prototype.load = function () {
        var self = this, dir = this.crumbs[this.crumbs.length - 1];
        this.ask = (this.ask || 0) + 1;
        var ask = this.ask;
        if (!dir) { this.drawRoot(App.Nas.folders()); return; }
        if (!this.sections.length) { this.reset(); this.note('Завантаження…'); }
        App.Nas.folder(dir.key, function (err, data) {
            if (ask !== self.ask) { return; }
            if (err) { self.fail(err); return; }
            App.History.continueIn(dir.key, function (it) {
                if (ask === self.ask) { self.drawFolder(data, it); }
            });
        });
    };

    Screen.prototype.reset = function () {
        this.keep = this.current() ? this.current().id : this.keep;
        App.clear(this.inner);
        this.focused = null;
        this.sections = [];
        this.bottom = 6;
    };

    Screen.prototype.note = function (text) {
        var n = App.el('div', 'note', text);
        n.style.top = this.bottom + 'px';
        this.inner.appendChild(n);
        this.bottom += 90;
    };

    Screen.prototype.title = function (icon, text) {
        var h = App.el('div', 'section_title');
        h.style.top = this.bottom + 'px';
        h.appendChild(App.icon(icon, 32));
        h.appendChild(document.createTextNode(text));
        this.inner.appendChild(h);
        this.bottom += 62;
    };

    /* sec: { cols, w, h, strip, items: [{ id, fill(node), go(), red() }] } */
    Screen.prototype.add = function (sec) {
        var gap = 28, i, n, rows;
        if (!sec.items.length) { return; }
        sec.top = this.bottom;
        sec.gap = gap;
        sec.x = 0;
        if (sec.strip) { sec.cols = sec.items.length; }
        sec.box = App.el('div', 'section');
        for (i = 0; i < sec.items.length; i++) {
            n = App.el('div', 'item');
            place(n, (i % sec.cols) * (sec.w + gap), Math.floor(i / sec.cols) * (sec.h + gap), sec.w, sec.h);
            sec.items[i].node = n;
        }
        rows = Math.ceil(sec.items.length / sec.cols);
        place(sec.box, 0, sec.top, WIDTH, 0);
        this.inner.appendChild(sec.box);
        this.bottom += rows * (sec.h + gap) + 14;
        this.sections.push(sec);
    };

    Screen.prototype.done = function () {
        var s, i;
        this.s = Math.min(this.s, Math.max(0, this.sections.length - 1));
        this.i = this.sections.length ? Math.min(this.i, this.sections[this.s].items.length - 1) : 0;
        if (this.keep) {
            for (s = 0; s < this.sections.length; s++) {
                for (i = 0; i < this.sections[s].items.length; i++) {
                    if (this.sections[s].items[i].id === this.keep) { this.s = s; this.i = i; s = 1e9; break; }
                }
            }
        }
        this.focus();
    };

    Screen.prototype.drawRoot = function (list) {
        var self = this, items = App.History.continueList(12);
        this.reset();
        if (items.length) {
            items = items.map(function (it, n) {
                return {
                    id: 'c:' + it.path,
                    fill: function (e) {
                        if (!n) { resume(e, it); return; }
                        card(e, it.info, it.info.title, [it.info.episode !== null && it.info.season ? it.info.season + ' сезон, ' + it.info.episode + ' серія' : '',
                            it.position ? left(it) : ''].filter(Boolean).join(' · ') || it.info.sub,
                            it.position ? line(it.position, it.duration) : badge('next', it.after ? 'наступна' : 'далі'));
                    },
                    go: function () { App.playItem(it); },
                    red: function () { App.History.forget(it.entry); self.load(); },
                    hint: 'прибрати з переліку'
                };
            });
            this.add({ cols: 1, w: WIDTH, h: HERO_H, items: items.slice(0, 1) });
            if (items.length > 1) {
                this.title('clock', 'Продовжити перегляд');
                this.add({ strip: true, w: THUMB_W, h: 312, items: items.slice(1) });
            }
        }
        this.title('folder', 'Папки');
        this.dirs(list.map(function (d) {
            var it = self.dirItem(shownDir(d));
            it.red = function () { App.removeFolder(shownDir(d)); };
            it.hint = 'прибрати папку з апки';
            return it;
        }).concat([{ id: 'add', dir: { title: 'Додати папку' }, icon: 'plus', go: App.addFolder }]));
        this.done();
    };

    /* додана папка: назву беремо з імені на диску, спільні папки лишаємо як є */
    function shownDir(d) {
        var way = d.key.split('/'), n = way.length > 2 ? App.Name.dir(way[way.length - 1]) : { title: d.title, sub: '' };
        return { key: d.key, title: n.title, sub: n.sub };
    }

    Screen.prototype.dirItem = function (d) {
        var self = this;
        return {
            id: 'd:' + d.key, dir: d, icon: 'folder',
            go: function () { App.push(new Screen(self.crumbs.concat([{ key: d.key, title: d.title + (/^Сезон/.test(d.sub || '') ? ', ' + d.sub.split(' · ')[0].toLowerCase() : '') }]))); }
        };
    };

    Screen.prototype.drawFolder = function (data, it) {
        var self = this;
        this.reset();
        if (it) {
            this.add({ cols: 1, w: WIDTH, h: 150, items: [{
                id: 'continue', fill: function (n) { resume(n, it, true); }, go: function () { App.playItem(it); }
            }] });
        }
        this.dirs(data.dirs.map(function (d) { return self.dirItem(d); }));
        this.add({ cols: 4, w: THUMB_W, h: data.files.some(function (f) { return f.info.episode !== null; }) ? CARD_H : FILM_H, items: data.files.map(function (f) {
            return {
                id: 'f:' + f.path,
                fill: function (n) {
                    var w = App.History.of(f), mark = null, going = w && !w.done;
                    if (w && w.seen) { mark = badge('check', 'переглянуто', 'seen_badge'); }
                    else if (going) { mark = line(w.position, w.duration); }
                    card(n, f.info, f.title, [f.info.episode === null ? f.info.year : '', going ? left(w) : (w ? App.minutes(w.duration) : ''), going ? '' : f.ext, going ? '' : size(f.size)]
                        .filter(Boolean).join(' · '), mark, w && w.seen);
                },
                go: function () { App.Player.open(f, self.crumbs, data.files); }
            };
        }) });
        if (!data.dirs.length && !data.files.length) { this.note('У цій папці немає відео'); }
        this.done();
    };

    Screen.prototype.current = function () {
        var sec = this.sections[this.s];
        return sec ? sec.items[this.i] : null;
    };

    Screen.prototype.focus = function () {
        var sec = this.sections[this.s], old = this.focused, row, y, x, a, i, k, n, r, top;
        if (old) { old.classList.remove('focus'); }
        if (!sec) { move(this.inner, 0, 0); return; }
        this.focused = sec.items[this.i].node;
        this.focused.classList.add('focus');
        row = Math.floor(this.i / sec.cols);
        y = sec.top + row * (sec.h + sec.gap);
        /* перший рядок тримаємо разом із заголовком розділу, решту приблизно по центру */
        y = this.s === 0 && row === 0 ? 0 : Math.max(0, Math.min(this.bottom - VIEW - 10, y - (VIEW - sec.h) / 2));
        move(this.inner, 0, y);
        if (sec.strip) {
            x = Math.max(0, this.i - 3) * (sec.w + sec.gap);
            if (this.i * (sec.w + sec.gap) < sec.x) { sec.x = this.i * (sec.w + sec.gap); } else if (x > sec.x) { sec.x = x; }
            move(sec.box, sec.x, 0);
        }
        /* у сторінці тримаємо лише те, що поблизу екрана: пам'яті в телевізора мало */
        for (a = 0; a < this.sections.length; a++) {
            k = this.sections[a];
            for (i = 0; i < k.items.length; i++) {
                r = k.strip ? 0 : Math.floor(i / k.cols);
                top = k.top + r * (k.h + k.gap);
                n = k.items[i];
                if (top > y - VIEW && top < y + VIEW * 2) {
                    if (!n.filled) { n.filled = true; n.fill(n.node); k.box.appendChild(n.node); }
                } else if (n.filled) {
                    n.filled = false;
                    k.box.removeChild(n.node);
                    n.node.className = 'item';
                    App.clear(n.node);
                }
            }
        }
        App.setText(this.hint, sec.items[this.i].hint || '');
        App.toggle(this.hint, 'on', !!sec.items[this.i].hint);
    };

    Screen.prototype.key = function (k) {
        var sec = this.sections[this.s], col, to, seen;
        if (k === 'back') { App.pop(); return; }
        if (!sec) { return; }
        /* коли кнопку тримають, гортаємо без анімації: вона не встигає */
        App.toggle(this.inner, 'fast', Date.now() - this.pressed < 250);
        this.pressed = Date.now();
        col = this.i % sec.cols;
        if (k === 'left' && col > 0) { this.i--; }
        else if (k === 'right' && col < sec.cols - 1 && this.i + 1 < sec.items.length) { this.i++; }
        else if (k === 'down' && Math.floor(this.i / sec.cols) < Math.floor((sec.items.length - 1) / sec.cols)) {
            this.i = Math.min(sec.items.length - 1, this.i + sec.cols);
        }
        else if (k === 'up' && this.i >= sec.cols) { this.i -= sec.cols; }
        else if ((k === 'down' && this.sections[this.s + 1]) || (k === 'up' && this.s > 0)) {
            seen = sec.strip ? this.i - Math.round(sec.x / (sec.w + sec.gap)) : col;
            this.s += k === 'down' ? 1 : -1;
            to = this.sections[this.s];
            if (to.strip) { this.i = Math.min(to.items.length - 1, seen + Math.round(to.x / (to.w + to.gap))); }
            else {
                seen = Math.min(seen, to.cols - 1);
                this.i = Math.min(to.items.length - 1, k === 'down' ? seen : Math.floor((to.items.length - 1) / to.cols) * to.cols + seen);
            }
        }
        else if (k === 'ok' || k === 'play') { sec.items[this.i].go(); return; }
        else if (k === 'red' && sec.items[this.i].red) { sec.items[this.i].red(); return; }
        else { return; }
        this.focus();
    };

    return Screen;
}());

/* Відкрити пункт «Продовжити»: знаходимо файл у його папці, щоб працювала й черга. */
App.playItem = function (it) {
    var dir = it.crumbs[it.crumbs.length - 1];
    App.Nas.folder(dir.key, function (err, data) {
        var i;
        if (err) { App.toast(App.problem(err)); return; }
        for (i = 0; i < data.files.length; i++) {
            if (data.files[i].path === it.path) { App.Player.open(data.files[i], it.crumbs, data.files); return; }
        }
        App.toast('Цього файлу вже немає на диску');
    });
};
