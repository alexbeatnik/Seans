/* На екрані лише видимі рядки та по одному запасному з кожного боку. */
App.Library = (function () {
    var WIDTH = 1760, VIEW = 806;

    function size(b) {
        if (!b) { return ''; }
        return b >= 1073741824 ? (b / 1073741824).toFixed(1).replace('.', ',') + ' ГБ' : Math.max(1, Math.round(b / 1048576)) + ' МБ';
    }

    function line(it) {
        var p = App.el('span', 'line'), i = App.el('i');
        i.style.width = Math.min(100, Math.round(it.position / it.duration * 100)) + '%';
        p.appendChild(i);
        return p;
    }

    function left(it) { return 'Залишилося ' + App.minutes(it.duration - it.position); }
    function action(it) { return it.position ? 'Продовжити' : (it.info.episode !== null ? 'Наступна серія' : 'Дивитися'); }

    function resume(n, it, compact) {
        var t = App.el('span', 'bar_text'), b = App.el('span', 'bar_btn');
        n.className += compact ? ' bar' : ' bar hero';
        if (!compact) { t.appendChild(App.el('span', 'eyebrow', it.position ? 'Ви дивилися' : 'Далі в папці')); }
        t.appendChild(App.el('b', '', it.info.title));
        t.appendChild(App.el('small', '', [it.info.sub, it.position ? left(it) : ''].filter(Boolean).join('  ·  ')));
        b.appendChild(App.icon('play', 32));
        b.appendChild(document.createTextNode(action(it)));
        n.appendChild(t);
        n.appendChild(b);
        if (it.position) { n.appendChild(line(it)); }
    }

    function video(n, f) {
        var w = App.History.of(f), going = w && !w.done, info = f.info, label, meta;
        n.className += ' video';
        n.appendChild(App.icon(w && w.seen ? 'check' : 'play', 32));
        label = info.episode !== null ? info.title + '  ·  ' + info.sub : f.title;
        n.appendChild(App.el('b', '', label));
        meta = [going ? left(w) : (w && w.seen ? 'Переглянуто' : ''), info.episode === null && f.title.indexOf(info.year) < 0 ? info.year : '', f.ext, size(f.size)];
        n.appendChild(App.el('small', '', meta.filter(Boolean).join('  ·  ')));
        if (going && w.duration) { n.appendChild(line(w)); }
        if (w && w.seen) { n.className += ' seen'; }
    }

    function Screen(crumbs, root) {
        this.crumbs = crumbs;
        this.el = App.el('div', 'page');
        this.view = App.el('div', 'view');
        this.inner = App.el('div', 'inner');
        this.hint = App.footer(this.el);
        this.view.appendChild(this.inner);
        this.el.appendChild(this.view);
        this.sections = [];
        this.ask = this.s = this.i = 0;
        var head = App.el('div', 'crumbs'), path = root ? [{ title: root }].concat(crumbs) : crumbs;
        if (!path.length) { return; }
        path.slice(-2).forEach(function (c, i, list) {
            head.appendChild(App.icon('arrow', 26));
            head.appendChild(App.el(i === list.length - 1 ? 'b' : 'span', 'part', c.title));
        });
        this.el.appendChild(head);
    }

    Screen.prototype.show = function () { this.load(); };

    Screen.prototype.hide = function () {
        this.ask++;
        this.pending = false;
        this.reset();
    };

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
        this.add({ cols: list.length, w: 480, h: 84, items: list, fill: function (n, it) {
            n.className += ' btn';
            n.appendChild(document.createTextNode(it.text));
        } });
    };

    Screen.prototype.dirs = function (list) {
        this.add({ cols: 4, w: 422, h: 114, items: list, fill: function (n, it) {
            n.className += ' dir' + (it.act ? ' add' : '');
            n.appendChild(App.icon(it.icon === 'folder' ? 'folderSolid' : it.icon, 46));
            n.appendChild(App.el('b', it.dir.sub ? '' : 'alone', it.dir.title));
            if (it.dir.sub) { n.appendChild(App.el('small', '', it.dir.sub)); }
        } });
    };

    Screen.prototype.load = function () {
        var self = this, dir = this.crumbs[this.crumbs.length - 1], ask = ++this.ask;
        if (!dir) { this.home = true; this.drawRoot(App.Nas.folders()); return; }
        this.reset();
        this.note(this.auto ? 'Відкриваємо «' + dir.title + '»… «Назад» веде на головну.' : 'Завантаження…');
        App.Nas.folder(dir.key, function (err, data) {
            if (ask !== self.ask) { return; }
            if (err && self.auto) { App.pop(); App.toast(App.problem(err)); return; }
            self.auto = false;
            if (err) { self.fail(err); return; }
            App.History.continueIn(dir.key, function (it) {
                if (ask === self.ask) { self.drawFolder(data, it); }
            });
        });
    };

    /* Флешку вставили чи витягли. Доки людина нічого не натиснула, виділеним лишається перше. */
    Screen.prototype.refresh = function () {
        if (!this.home) { return; }
        if (!this.touched) { this.sections = []; this.s = this.i = 0; }
        this.drawRoot(App.Nas.folders());
    };

    Screen.prototype.reset = function () {
        var sec = this.sections[this.s];
        if (sec) { this.keep = sec.items[this.i].path || sec.items[this.i].id; }
        App.clear(this.inner);
        this.inner.style.top = '0px';
        this.hint.className = 'hint';
        this.focused = null;
        this.sections = [];
        this.bottom = 0;
    };

    Screen.prototype.note = function (text) {
        var n = App.el('div', 'note', text);
        n.style.top = this.bottom + 'px';
        this.inner.appendChild(n);
        this.bottom += 90;
    };

    Screen.prototype.title = function (text, count) {
        var h = App.el('div', 'section_title', text);
        h.style.top = this.bottom + 'px';
        if (count) { h.appendChild(App.el('span', '', count)); }
        this.inner.appendChild(h);
        this.bottom += 54;
        return h;
    };

    Screen.prototype.add = function (sec) {
        if (!sec.items.length) { return; }
        sec.top = this.bottom;
        sec.step = sec.h + (sec.gap || 24);
        sec.rows = sec.strip ? 1 : Math.ceil(sec.items.length / sec.cols);
        sec.first = sec.end = sec.offset = 0;
        sec.nodes = {};
        sec.box = App.el('div', 'section');
        this.inner.appendChild(sec.box);
        this.bottom += (sec.rows - 1) * sec.step + sec.h + 26;
        this.sections.push(sec);
    };

    Screen.prototype.done = function () {
        var s, i, items;
        this.s = Math.min(this.s, Math.max(0, this.sections.length - 1));
        this.i = this.sections.length ? Math.min(this.i, this.sections[this.s].items.length - 1) : 0;
        /* відео з переліку стало останнім, отже, перейшло нагору */
        if (this.again) { this.again = false; this.s = this.i = 0; }
        else if (this.keep) {
            find: for (s = 0; s < this.sections.length; s++) {
                items = this.sections[s].items;
                for (i = 0; i < items.length; i++) {
                    if ((items[i].path || items[i].id) === this.keep) { this.s = s; this.i = i; break find; }
                }
            }
        }
        this.focus();
    };

    Screen.prototype.forget = function (it) { App.History.forget(it.entry); this.load(); };

    Screen.prototype.recent = function (items) {
        var self = this;
        if (!items.length) { return; }
        this.add({ strip: true, cols: 3, w: 570, h: 120, items: items, title: this.title('Продовжити перегляд', items.length > 3 ? items.length : 0),
            go: function (it) { self.again = !self.home; self.playItem(it); }, red: function (it) { self.forget(it); }, hint: 'Прибрати з переліку',
            fill: function (n, it) {
                n.className += ' recent';
                n.appendChild(App.el('b', '', it.info.title));
                n.appendChild(App.el('small', '', [it.info.sub, it.position ? left(it) : action(it)].filter(Boolean).join(' · ')));
                if (it.position) { n.appendChild(line(it)); }
            } });
    };

    Screen.prototype.drawRoot = function (list) {
        var self = this, items = App.History.continueList(12), usb = App.Usb.drives(), start = App.startDir(), welcome;
        this.reset();
        if (items.length) {
            this.add({ cols: 1, w: WIDTH, h: 268, items: items.slice(0, 1), fill: resume,
                go: function (it) { self.playItem(it); }, red: function (it) { self.forget(it); }, hint: 'Прибрати з переліку' });
            this.recent(items.slice(1));
        } else {
            welcome = App.el('div', 'hero welcome');
            welcome.appendChild(App.el('b', '', 'Моя бібліотека'));
            welcome.appendChild(App.el('span', '', list.length || usb.length ? 'Тут з’являться відео, які ви почали дивитися.' :
                (App.Usb.reading() ? 'Читаємо флешку…' : 'Вставте флешку або додайте папку з мережевого диска.')));
            this.inner.appendChild(welcome);
            this.bottom += 340;
        }
        this.title(usb.length ? 'Папки й флешки' : 'Папки', list.length + usb.length);
        this.dirs(list.map(function (d) {
            var it = self.dirItem(shownDir(d));
            it.red = function () { App.removeFolder(it.dir); };
            it.hint = 'Прибрати папку';
            return it;
        }).concat(usb.map(function (d) {
            var it = self.dirItem(d);
            it.icon = 'usb';
            return it;
        }), [{ id: 'add', dir: { title: 'Додати папку' }, icon: 'plus', act: true, go: App.addFolder }],
            list.length || usb.length || start ? [{ id: 'start', dir: { title: 'Відкривати одразу', sub: start ? start[start.length - 1].title : 'Головна' }, icon: 'home', act: true, go: App.chooseStart }] : [],
            App.History.any() ? [{ id: 'clear', dir: { title: 'Скинути історію' }, icon: 'restart', act: true, go: App.clearHistory }] : []));
        this.done();
    };

    function shownDir(d) {
        var way = d.key.split('/'), n = way.length > 2 ? App.Name.dir(way[way.length - 1]) : { title: d.title, sub: '' };
        return { key: d.key, title: n.title, sub: n.sub };
    }

    function crumb(d) { return { key: d.key, title: d.title + (/^Сезон/.test(d.sub || '') ? ', ' + d.sub.split(' · ')[0].toLowerCase() : '') }; }

    Screen.prototype.dirItem = function (d) {
        var self = this;
        return {
            id: 'd:' + d.key, dir: d, icon: 'folder',
            go: function () { App.push(new Screen(self.crumbs.concat([crumb(d)]))); }
        };
    };

    Screen.prototype.drawFolder = function (data, it) {
        var self = this, key = this.crumbs[this.crumbs.length - 1].key, start = App.startDir();
        this.reset();
        if (it) {
            this.add({ cols: 1, w: WIDTH, h: 130, items: [{ id: 'continue', go: function () { self.playItem(it); } }],
                fill: function (n) { resume(n, it, true); } });
        }
        /* апка може відкриватися одразу тут, повз головну: решту початого показуємо й у цій папці */
        if (this.crumbs.length === 1 || (start && start[start.length - 1].key === key)) {
            this.recent(App.History.continueList(12, key).filter(function (r) {
                return !it || (r.path !== it.path && (it.info.episode === null || r.info.title !== it.info.title));
            }));
        }
        if (data.dirs.length) {
            this.title('Папки', data.dirs.length);
            this.dirs(data.dirs.map(function (d) { return self.dirItem(d); }));
        }
        if (data.files.length) {
            this.title('Відео', data.files.length);
            this.add({ cols: 1, w: WIDTH, h: 92, gap: 18, items: data.files, fill: video,
                go: function (f) { App.Player.open(f, self.crumbs, data.files); } });
        } else if (!data.dirs.length) { this.note('У цій папці немає відео'); }
        this.done();
    };

    /* Діапазон індексів обчислюємо за висотою рядка, без обходу всієї папки. */
    function render(sec, y) {
        var first, end, i, n, row, col;
        if (sec.strip) {
            first = sec.offset;
            end = Math.min(sec.items.length, first + sec.cols);
        } else {
            first = Math.max(0, Math.floor((y - sec.top) / sec.step) - 1) * sec.cols;
            end = Math.min(sec.items.length, (Math.ceil((y + VIEW - sec.top) / sec.step) + 1) * sec.cols);
        }
        for (i = sec.first; i < sec.end; i++) {
            if (i < first || i >= end) { sec.box.removeChild(sec.nodes[i]); delete sec.nodes[i]; }
        }
        for (i = first; i < end; i++) {
            n = sec.nodes[i];
            if (n && !sec.strip) { continue; }
            if (!n) {
                n = sec.nodes[i] = App.el('div', 'item');
                row = sec.strip ? 0 : Math.floor(i / sec.cols);
                n.style.cssText = 'top:' + (sec.top + row * sec.step) + 'px;width:' + sec.w + 'px;height:' + sec.h + 'px';
                sec.fill(n, sec.items[i]);
                sec.box.appendChild(n);
            }
            col = sec.strip ? i - first : i % sec.cols;
            n.style.left = col * (sec.w + 24) + 'px';
        }
        sec.first = first;
        sec.end = end;
    }

    Screen.prototype.focus = function () {
        var sec = this.sections[this.s], row, y, hint, a;
        if (this.focused) { this.focused.classList.remove('focus'); }
        if (!sec) { return; }
        if (sec.strip) {
            sec.offset = Math.max(this.i - sec.cols + 1, Math.min(sec.offset, this.i));
            if (sec.items.length > sec.cols) { App.setText(sec.title.lastChild, (this.i + 1) + ' із ' + sec.items.length); }
        }
        row = sec.strip ? 0 : Math.floor(this.i / sec.cols);
        y = sec.top + row * sec.step;
        y = !row && y + sec.h <= VIEW ? 0 : Math.max(0, Math.min(this.bottom - 26 - VIEW, y - (VIEW - sec.h) / 2));
        this.inner.style.top = -y + 'px';
        for (a = 0; a < this.sections.length; a++) { render(this.sections[a], y); }
        this.focused = sec.nodes[this.i];
        this.focused.classList.add('focus');
        hint = sec.hint || sec.items[this.i].hint || '';
        App.setText(this.hint, hint);
        App.toggle(this.hint, 'on', !!hint);
    };

    Screen.prototype.key = function (k) {
        var sec = this.sections[this.s], col, to, it;
        this.touched = true;
        if (this.pending) {
            if (k === 'ok' || k === 'play') { return; }
            this.pending = false;
            this.ask++;
            App.dismissToast();
            if (k === 'back') { return; }
        }
        if (k === 'back') { App.pop(); return; }
        if (!sec) { return; }
        it = sec.items[this.i];
        col = sec.strip ? this.i - sec.offset : this.i % sec.cols;
        if (k === 'left' && (sec.strip || col > 0) && this.i > 0) { this.i--; }
        else if (k === 'right' && (sec.strip || col < sec.cols - 1) && this.i + 1 < sec.items.length) { this.i++; }
        else if (k === 'down' && Math.floor(this.i / sec.cols) < sec.rows - 1) {
            this.i = Math.min(sec.items.length - 1, this.i + sec.cols);
        }
        else if (k === 'up' && !sec.strip && this.i >= sec.cols) { this.i -= sec.cols; }
        else if ((k === 'down' && this.sections[this.s + 1]) || (k === 'up' && this.s > 0)) {
            this.s += k === 'down' ? 1 : -1;
            to = this.sections[this.s];
            this.i = Math.min(to.items.length - 1, to.offset + Math.min(col, to.cols - 1) + (k === 'down' ? 0 : (to.rows - 1) * to.cols));
        }
        else if (k === 'ok' || k === 'play') { (sec.go || it.go)(it); return; }
        else if (k === 'red' && (sec.red || it.red)) { (sec.red || it.red)(it); return; }
        else { return; }
        this.focus();
    };

    Screen.prototype.playItem = function (it) {
        var self = this, dir = it.crumbs[it.crumbs.length - 1], ask = this.ask;
        if (this.pending) { return; }
        this.pending = true;
        App.toast('Відкриваємо відео…');
        App.Nas.folder(dir.key, function (err, data) {
            var i;
            if (ask !== self.ask || App.top() !== self) { return; }
            self.pending = false;
            App.dismissToast();
            if (err) { App.toast(App.problem(err)); return; }
            for (i = 0; i < data.files.length; i++) {
                if (data.files[i].path === it.path) { App.Player.open(data.files[i], it.crumbs, data.files); return; }
            }
            App.toast('Цього файлу вже немає на диску');
        });
    };

    Screen.shown = shownDir;
    Screen.crumb = crumb;
    return Screen;
}());
