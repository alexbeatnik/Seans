/* Папки з NAS: пошук дисків у мережі, вхід, вибір папки, прибирання. */
(function () {
    App.problem = function (err) {
        var k = err && err.kind;
        if (k === 'usb') { return 'Не вдалося прочитати флешку. Перевірте, чи її вставлено.'; }
        if (k === 'network') { return 'NAS не відповідає. Перевірте, що він увімкнений і в тій самій мережі, що й телевізор.'; }
        if (k === 'auth') { return 'NAS не прийняв логін чи пароль.'; }
        if (k === 'denied') { return 'З цим логіном папка закрита.'; }
        if (k === 'share' || k === 'notfound') { return 'Такої папки на NAS уже немає.'; }
        if (k === 'module') { return 'Не запустився модуль, який читає NAS.'; }
        if (k === 'address') { return 'Впишіть адресу диска.'; }
        return 'Не вдалося відкрити папку на NAS.';
    };

    /* Вікно з полями й кнопками, по яких ходять стрілками. */
    function panel(title, text) {
        var s = { el: App.el('div', 'page'), box: App.el('div', 'panel'), items: [], i: 0 };
        App.footer(s.el);
        s.el.appendChild(App.el('div', 'cinema'));
        s.el.appendChild(s.box);
        s.box.appendChild(App.el('h1', '', title));
        s.note = App.el('p', '', text || '');
        s.box.appendChild(s.note);
        function add(e, go) {
            e.go = go;
            s.box.appendChild(e);
            s.items.push(e);
            s.mark();
            return e;
        }
        s.input = function (label, value, type) {
            var e = App.el('input');
            e.type = type || 'text';
            e.value = value || '';
            e.placeholder = label;
            return add(e, function () { e.focus(); });
        };
        s.button = function (label, go, icon) {
            var b = App.el('div', 'btn');
            if (icon) { b.appendChild(App.icon(icon, 36)); }
            b.appendChild(App.el('b', '', label));
            b.appendChild(App.icon('arrow', 30, 'arrow'));
            return add(b, go);
        };
        s.clear = function () { s.items.forEach(function (e) { s.box.removeChild(e); }); s.items = []; s.i = 0; };
        s.say = function (t, bad, wait) { App.setText(s.note, t); App.toggle(s.note, 'bad', bad); App.toggle(s.box, 'waiting', wait); };
        s.mark = function () {
            var from = Math.max(0, Math.min(s.i - 2, s.items.length - 5));
            s.items.forEach(function (e, n) {
                e.style.display = n >= from && n < from + 5 ? 'block' : 'none';
                App.toggle(e, 'focus', n === s.i);
            });
        };
        s.key = function (k) {
            if (k === 'back') { App.pop(); return; }
            if (k === 'up' || k === 'left') { s.i = Math.max(0, s.i - 1); }
            if (k === 'down' || k === 'right') { s.i = Math.min(s.items.length - 1, s.i + 1); }
            if (k === 'ok' && s.items[s.i]) { s.items[s.i].go(); return; }
            s.mark();
        };
        return s;
    }

    /*
     * Диски, які відповіли в домашній мережі. Далі вхід на вибраний, після нього done(nas, спільні папки).
     * first — перший запуск, головної ще немає: звідси можна піти й до флешки.
     */
    App.diskScreen = function (done, first) {
        var s = panel('Мережевий диск'), key = s.key, disks = [], stop = null, moved = false;
        function list(ended) {
            var on = moved && s.items[s.i] ? s.items[s.i].textContent : '';
            s.clear();
            disks.forEach(function (d) {
                var b = s.button(d.name || d.host, function () { App.push(App.loginScreen(d, done)); }, 'server');
                b.className += ' disk';
                if (d.name) { b.appendChild(App.el('small', '', d.host)); }
            });
            if (first && App.Usb.any()) { s.button('Дивитися з флешки', function () { App.reset(new App.Library([])); }, 'usb'); }
            if (ended) { s.button('Шукати знову', search, 'search'); }
            s.button('Ввести адресу вручну', function () { App.push(App.loginScreen(null, done)); }, 'settings');
            /* список росте, а виділення лишається на тій самій кнопці */
            s.items.forEach(function (e, n) { if (e.textContent === on) { s.i = n; } });
            s.mark();
        }
        function search() {
            if (stop) { stop(); }
            disks = [];
            moved = false;
            s.say('Шукаємо диски в домашній мережі…', false, true);
            list(false);
            App.Nas.restart();
            stop = App.Nas.scan(function (d) {
                disks.push(d);
                s.say('Виберіть свій диск. Шукаємо далі…', false, true);
                list(false);
            }, function (err) {
                stop = null;
                if (disks.length) { s.say('Виберіть свій диск.'); }
                else { s.say(err ? App.problem(err) : 'Дисків не знайдено. Перевірте, чи ввімкнено диск і чи він у тій самій мережі, що й телевізор.', true); }
                list(true);
            });
        }
        s.refresh = function () { list(!stop); };
        s.hide = function () {
            if (stop) { stop(); stop = null; s.say(disks.length ? 'Виберіть свій диск.' : 'Виконайте пошук або введіть адресу диска.'); list(true); }
        };
        s.key = function (k) { moved = moved || k !== 'ok'; key(k); };
        search();
        return s;
    };

    /* Вхід на диск: disk знайдено пошуком або вже збережено; без нього питаємо й адресу. */
    App.loginScreen = function (disk, done) {
        var s = panel(disk ? 'Вхід на ' + (disk.name || disk.host) : 'Вхід на диск', 'Логін і пароль ті самі, з якими диск відкривається на комп’ютері. Без пароля вхід гостем.'), host, user, pass, busy = false;
        if (!disk) { host = s.input('Адреса диска'); }
        user = s.input('Логін', disk ? disk.user : '');
        pass = s.input('Пароль', '', 'password');
        s.button('Підключитися', function () {
            if (busy) { return; }
            busy = true;
            s.say('Підключаємося…', false, true);
            App.Nas.restart();
            App.Nas.login(disk || { host: host.value }, user.value, pass.value, function (err, n, shares) {
                busy = false;
                if (App.top() !== s) { return; }
                if (err) { s.say(!pass.value && (err.kind === 'auth' || err.kind === 'denied') ? 'NAS не пускає гостей: впишіть логін і пароль.' : App.problem(err), true); return; }
                done(n, shares);
            });
        });
        if (disk && disk.id) { s.button('Інший диск', function () { App.push(App.diskScreen(done)); }); }
        return s;
    };

    /* Провідник по NAS: спільні папки, у них папки; додається та, у якій людина зараз. */
    function picker(nas, shares, crumbs) {
        var s = new App.Library(crumbs, nas.name || nas.host);
        function open(d) { return { id: 'd:' + d.key, dir: d, icon: crumbs.length ? 'folder' : 'server', go: function () { App.push(picker(nas, shares, crumbs.concat([d]))); } }; }
        s.load = function () {
            var here = crumbs[crumbs.length - 1], ask = ++s.ask;
            if (!here) {
                s.reset();
                s.title('Спільні папки на диску');
                s.dirs(shares.map(function (n) { return open({ key: nas.id + '/' + n, title: n }); }).concat([
                    { id: 'other', dir: { title: 'Інший диск чи логін' }, icon: 'settings', go: function () { App.push(App.diskScreen(opened)); } }
                ]));
                if (!shares.length) { s.note('NAS не показує спільних папок для цього логіна.'); }
                s.done();
                return;
            }
            s.reset();
            s.note('Завантаження…');
            App.Nas.folder(here.key, function (err, data) {
                if (ask !== s.ask) { return; }
                s.reset();
                if (err) {
                    s.note(App.problem(err));
                    s.buttons([{ text: 'Увійти з іншим логіном', go: function () { App.push(App.loginScreen(nas, opened)); } }]);
                    s.done();
                    return;
                }
                s.buttons([{ text: 'Додати цю папку', go: function () {
                    var fresh = App.Nas.add(here.key, here.title);
                    App.reset(new App.Library([]));
                    App.toast(fresh ? 'Папку «' + here.title + '» додано' : 'Цю папку вже додано');
                } }]);
                s.note('Тут відео: ' + data.files.length + ', папок: ' + data.dirs.length);
                s.dirs(data.dirs.map(open));
                s.done();
            });
        };
        return s;
    }

    function opened(nas, shares) { App.push(picker(nas, shares, [])); }

    /* «Додати папку»: якщо NAS уже знаємо, одразу показуємо його папки. */
    App.addFolder = function () {
        var nas = App.Nas.nases()[0], screen = App.top(), ask = screen.ask;
        if (screen.pending) { return; }
        if (!nas) { App.push(App.diskScreen(opened)); return; }
        screen.pending = true;
        App.toast('Підключаємося до диска…');
        App.Nas.restart();
        App.Nas.shares(nas.id, function (err, shares) {
            var s;
            if (App.top() !== screen || screen.ask !== ask) { return; }
            screen.pending = false;
            App.dismissToast();
            if (!err) { opened(nas, shares); return; }
            s = App.loginScreen(nas, opened);
            App.push(s);
            s.say(App.problem(err), true);
        });
    };

    App.removeFolder = function (d) {
        var s = panel('Прибрати папку «' + d.title + '»?', 'Файли на диску й історія перегляду збережуться.');
        s.button('Не прибирати', App.pop);
        s.button('Прибрати', function () { App.Nas.remove(d.key); App.pop(); });
        App.push(s);
    };

    App.clearHistory = function () {
        var s = panel('Скинути історію перегляду?', 'Зникнуть усі позначки «переглянуто» й місця, де ви зупинилися. Вхід на диск, папки й самі відео залишаться.');
        s.button('Не скидати', App.pop);
        s.button('Скинути', function () { App.History.clear(); App.pop(); App.toast('Історію перегляду скинуто'); });
        App.push(s);
    };

    /* ---------- Папка, яка відкривається під час запуску ---------- */

    /* Шлях до неї, як у App.Library, або null: тоді відкривається головна. */
    App.startDir = function () {
        var way, top;
        try { way = JSON.parse(App.store.get('start')); } catch (e) { return null; }
        if (!Array.isArray(way) || !way.length || !way.every(function (c) { return c && typeof c.key === 'string'; })) { return null; }
        top = App.Nas.folders().concat(App.Usb.drives()).filter(function (d) { return d.key === way[0].key; })[0];
        /* папку прибрали з апки; флешка ж може з'явитися згодом */
        if (!top && !App.Usb.owns(way[0].key)) { return null; }
        if (top && App.Usb.owns(top.key)) { way[0].title = top.title; }
        return way;
    };

    function startPicker(crumbs) {
        var s = new App.Library(crumbs, 'Відкривати одразу'), here = crumbs[crumbs.length - 1];
        function open(icon) {
            return function (d) {
                return { id: 'd:' + d.key, dir: d, icon: icon, go: function () { App.push(startPicker(crumbs.concat([App.Library.crumb(d)]))); } };
            };
        }
        function choose(way) {
            App.store.set('start', way ? JSON.stringify(way) : '');
            App.reset(new App.Library([]));
            App.toast(way ? 'Під час запуску відкриватиметься «' + here.title + '»' : 'Під час запуску відкриватиметься головна');
        }
        s.load = function () {
            var ask = ++s.ask;
            s.reset();
            if (!here) {
                s.title('Що відкривати під час запуску');
                s.dirs([{ id: 'home', dir: { title: 'Головна' }, icon: 'home', go: function () { choose(null); } }].concat(
                    App.Nas.folders().map(App.Library.shown).map(open('folder')), App.Usb.drives().map(open('usb'))));
                s.done();
                return;
            }
            s.note('Завантаження…');
            App.Nas.folder(here.key, function (err, data) {
                if (ask !== s.ask) { return; }
                s.reset();
                if (err) { s.note(App.problem(err)); s.done(); return; }
                s.buttons([{ text: 'Відкривати цю папку', go: function () { choose(crumbs); } }]);
                s.note('Тут відео: ' + data.files.length + ', папок: ' + data.dirs.length);
                s.dirs(data.dirs.map(open('folder')));
                s.done();
            });
        };
        return s;
    }

    App.chooseStart = function () { App.push(startPicker([])); };

    /* Поверх головної, щоб «Назад» вів на неї. Не відкрилася — лишається головна. */
    function openStart(way) {
        var s = new App.Library(way);
        s.auto = true;
        App.push(s);
    }

    /* Телевізор міг увімкнутися щойно й ще не побачити флешку: відкриємо, коли вона з'явиться, якщо людина ще нічого не натиснула. */
    App.usbChanged = function () {
        var s = App.top(), way = App.startDir();
        if (!s) { return; }
        if (s.home && !s.touched && way && App.Usb.owns(way[0].key) && Date.now() - began < 60000 &&
                App.Usb.drives().some(function (d) { return d.key === way[0].key; })) { openStart(way); return; }
        if (s.refresh) { s.refresh(); }
    };

    var began = Date.now();

    App.start = function () {
        var way = App.startDir();
        if (way || App.Nas.folders().length) {
            App.reset(new App.Library([]));
            if (way) { openStart(way); }
            return;
        }
        App.Usb.whenKnown(function () { App.reset(App.Usb.any() ? new App.Library([]) : App.diskScreen(opened, true)); });
    };
}());
