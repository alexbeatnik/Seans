/* Плеєр «Здибанки» на повний екран, керований пультом. Відео декодує сам телевізор (AVPlay). */
App.Player = (function () {
    var IDLE = 4000, OPENS = 10, S = null, ui = null, run = 0;

    function av() { return window.webapis && window.webapis.avplay; }
    function quiet(fn) { try { return fn(); } catch (e) { return undefined; } }
    function log(text) { App.Log.add(text + (S ? ', місце ' + App.clock(S.time) : '')); }

    /* ---------- Вигляд ---------- */

    function build() {
        var u = { el: App.el('div', 'player') };
        function box(cls, parent) { var e = App.el('div', cls); (parent || u.el).appendChild(e); return e; }
        u.subs = box('pl_subs');
        u.spin = box('pl_spin');
        u.center = box('pl_center');
        u.center.appendChild(App.icon('play', 64));
        u.top = box('pl_top');
        u.title = box('pl_title', u.top);
        u.where = box('pl_where', u.top);
        u.bottom = box('pl_bottom');
        u.resume = box('pl_resume', u.bottom);
        u.seek = box('pl_seek', u.bottom);
        u.track = box('pl_track', u.seek);
        u.played = box('pl_played', u.track);
        u.knob = box('pl_knob', u.track);
        u.bubble = box('pl_bubble', u.track);
        u.actions = box('pl_actions', u.bottom);
        u.ends = box('pl_ends', u.bottom);
        u.panel = box('pl_panel');
        u.card = box('pl_card');
        u.key = key;
        return u;
    }

    function button(name, icon, text, go) {
        var b = App.el('div', 'pl_btn' + (text ? ' wide' : ''));
        if (icon) { b.appendChild(App.icon(icon, 40)); }
        if (text) { b.appendChild(App.el('span', '', text)); }
        b.name = name;
        b.go = go;
        return b;
    }

    function drawActions() {
        var old = S.buttons[S.b] && S.buttons[S.b].name;
        App.clear(ui.actions);
        S.buttons = [button('play', S.paused ? 'play' : 'pause', '', toggle)];
        if (S.follow) { S.buttons.push(button('next', 'next', '', goNext)); }
        S.buttons.push(button('back10', '', '−10', function () { jump(-10); }));
        S.buttons.push(button('fwd10', '', '+10', function () { jump(10); }));
        S.buttons.push(button('restart', 'restart', '', function () { S.target = 0; hideResume(); commit(); }));
        S.right = S.buttons.length;
        if (S.audio.length > 1) { S.buttons.push(button('audio', 'volume', 'Звук', function () { openMenu('audio'); })); }
        if (S.subs.length) { S.buttons.push(button('subs', 'subs', 'Субтитри', function () { openMenu('subs'); })); }
        if (S.files.length > 1) { S.buttons.push(button('queue', 'list', 'Далі в папці', function () { openMenu('queue'); })); }
        S.b = 0;
        S.buttons.forEach(function (b, n) {
            if (b.name === old) { S.b = n; }
            if (n === S.right) { addClock(); }
            ui.actions.appendChild(b);
        });
        if (S.right === S.buttons.length) { addClock(); }
        mark();
        progress();
    }

    function addClock() {
        ui.clock = App.el('div', 'pl_clock');
        ui.actions.appendChild(ui.clock);
    }

    function mark() {
        App.toggle(ui.seek, 'focus', S.row === 0);
        S.buttons.forEach(function (b, n) { App.toggle(b, 'focus', S.row === 1 && n === S.b); });
    }

    function progress() {
        var t = S.target !== null ? S.target : S.time, pct = S.duration ? Math.min(100, t / S.duration * 100) : 0;
        ui.played.style.width = pct + '%';
        ui.knob.style.left = pct + '%';
        ui.bubble.style.display = S.target !== null && S.duration ? 'block' : 'none';
        if (S.target !== null) { ui.bubble.style.left = Math.max(3, Math.min(97, pct)) + '%'; App.setText(ui.bubble, App.clock(t)); }
        App.setText(ui.ends, S.duration ? 'до ' + App.timeAt(S.duration - t) : '');
        if (ui.clock) { App.setText(ui.clock, App.clock(t) + ' / ' + (S.duration ? App.clock(S.duration) : '–:––')); }
    }

    function reveal(row) {
        clearTimeout(S.idle);
        if (row !== undefined) { S.row = row; mark(); }
        S.shown = true;
        ui.el.classList.remove('idle');
        if (!S.paused && S.ready) { S.idle = setTimeout(hide, IDLE); }
    }

    function hide() {
        if (!S || S.menu || S.card || S.paused) { return; }
        S.shown = false;
        ui.el.classList.add('idle');
        hideResume();
    }

    function hideResume() { ui.resume.style.display = 'none'; }

    /* Крутимо самі, двічі на секунду: анімація CSS забирає в телевізора стільки сил, що відео відкривається вдвічі довше. */
    function busy(on) {
        ui.spin.style.display = on ? 'block' : 'none';
        if (on === !!ui.turning) { return; }
        clearInterval(ui.turning);
        ui.turning = on ? setInterval(function () {
            ui.angle = ((ui.angle || 0) + 45) % 360;
            ui.spin.style.webkitTransform = ui.spin.style.transform = 'rotate(' + ui.angle + 'deg)';
        }, 500) : 0;
    }

    /* ---------- Відтворення ---------- */

    function open(file, crumbs, files) {
        var at = -1, i, w, info, me = ++run, mine;
        if (S) { release(); }
        for (i = 0; i < files.length; i++) { if (files[i].path === file.path) { at = i; break; } }
        w = App.History.of(file);
        S = {
            file: file, crumbs: crumbs, files: files, at: at, duration: w ? w.duration : 0, time: 0, target: null, sent: -1e9,
            paused: false, ready: false, seeking: false, over: false, audio: [], subs: [], sub: null, cues: null,
            opens: 0, noted: 0, buttons: [], b: 0, row: 1, shown: true, menu: null, card: null, follow: null, presses: 0,
            from: w && !w.done && w.position >= 5000 ? w.position : 0
        };
        mine = S;
        if (!ui) { ui = build(); }
        if (App.top() !== ui) { App.push(ui); }
        document.body.className = 'playing';
        ui.panel.style.display = ui.card.style.display = 'none';
        ui.center.style.display = 'none';
        App.setText(ui.subs, '');
        info = file.info || App.Name.file(file.path);
        App.setText(ui.title, info.title);
        App.setText(ui.where, info.sub || crumbs[crumbs.length - 1].title);
        App.setText(ui.resume, S.from ? 'Продовжуємо з ' + App.clock(S.from) + ', де ви зупинилися' : '');
        ui.resume.style.display = S.from ? 'inline-block' : 'none';
        S.time = S.from;
        log('Відкриваємо ' + file.path);
        busy(true);
        if (at >= 0 && files[at + 1]) { S.follow = { file: files[at + 1], crumbs: crumbs }; }
        drawActions();
        reveal(1);
        if (!S.follow && crumbs.length > 1) {
            App.History.fileAfter(file.path, crumbs, null, function (next, where) {
                if (S === mine && next) { S.follow = { file: next, crumbs: where }; drawActions(); }
            });
        }
        start(me);
    }

    function start(me) {
        var p = av(), began = Date.now();
        if (!p) { fail('Плеєр телевізора недоступний'); return; }
        function mine(fn) { return function (a, b) { if (me === run && S) { fn(a, b); } }; }
        try {
            p.open(App.Nas.fileUrl(S.file.path));
            p.setListener({
                onbufferingstart: mine(function () { S.wait = Date.now(); busy(true); }),
                onbufferingcomplete: mine(function () {
                    if (S.ready && Date.now() - S.wait > 2000) { log('Чекали на дані ' + (Date.now() - S.wait) + ' мс'); }
                    busy(false);
                }),
                onstreamcompleted: mine(ended),
                onerror: mine(function (type) { log('Помилка плеєра ' + type); fail(reason(type)); }),
                onsubtitlechange: mine(function (ms, text) { embedded(ms, text); })
            });
            p.setDisplayRect(0, 0, 1920, 1080);
            quiet(function () { p.setDisplayMethod('PLAYER_DISPLAY_MODE_LETTER_BOX'); });
            p.prepareAsync(mine(function () {
                var duration = quiet(function () { return p.getDuration(); });
                if (duration > 0) { S.duration = duration; }
                function go() { log('Відкрито за ' + (Date.now() - began) + ' мс, спроба ' + (S.opens + 1)); begin(); }
                if (!S.from && !/\.avi$/i.test(S.file.path)) { go(); return; }
                function fromStart() {
                    if (!S.from) { go(); return; }
                    /* після обриву не починаємо спочатку: місце в історії затерлося б */
                    if (S.cut !== undefined) { fail(cutText(S.cut)); return; }
                    S.time = 0;
                    hideResume();
                    go();
                }
                /*
                 * AVI телевізор часто відкриває без покажчика: перемотка тоді недоступна, а за хвилину-дві він каже
                 * «кінець». Видно це одразу, бо seekTo кидає виняток. Відкриваємо знову: наступна спроба здебільшого вдала.
                 */
                try { p.seekTo(S.from, mine(go), mine(fromStart)); } catch (e) {
                    log('Відкрилося без перемотки (' + e.name + '), спроба ' + (S.opens + 1));
                    if (++S.opens < OPENS) { release(); start(++run); } else { fromStart(); }
                }
            }), mine(function (e) { log('Не відкрилося: ' + (e && (e.name || e.message))); fail(reason(e && (e.name || e.message))); }));
        } catch (e) { fail(reason(e && e.name)); }
    }

    function begin() {
        try { av().play(); } catch (e) { fail(reason(e && e.name)); return; }
        S.ready = true;
        busy(false);
        quiet(function () { window.webapis.appcommon.setScreenSaver(window.webapis.appcommon.AppCommonScreenSaverState.SCREEN_SAVER_OFF); });
        S.timer = setInterval(tick, 250);
        S.asking = setTimeout(tracks, 700);
        reveal();
    }

    function reason(type) {
        type = String(type || '');
        if (App.Usb.owns(S.file.path) && !/NOT_SUPPORTED|FORMAT|CODEC/i.test(type)) { return 'Не вдалося прочитати відео. Перевірте, чи вставлено флешку'; }
        if (/CONNECTION|NETWORK/i.test(type)) { return 'Зв’язок із NAS перервався'; }
        if (/NOT_SUPPORTED|FORMAT|CODEC/i.test(type)) { return 'Телевізор не підтримує формат цього файлу'; }
        return 'Не вдалося відтворити відео' + (type ? ' (' + type + ')' : '');
    }

    function tick() {
        var t;
        if (!S || !S.ready || S.over) { return; }
        if (S.target === null && !S.seeking) {
            t = quiet(function () { return av().getCurrentTime(); });
            /* перед «кінцем» AVPlay скидає час на нуль: справжнє місце лишаємо */
            if (typeof t === 'number' && (t > 0 || S.time < 1000)) { S.time = t; }
        }
        if (S.cues) { App.setText(ui.subs, App.Subs.at(S.cues, S.time)); }
        if (S.shown) { progress(); }
        if (!S.paused && S.target === null && Math.abs(S.time - S.sent) >= 10000) { save(); }
        if (!S.paused && Date.now() - S.noted >= 60000) { S.noted = Date.now(); log('Грає'); }
    }

    /* Місце в історії: раз на 10 секунд, на паузі, на виході й наприкінці. */
    function save(position) {
        var t = position === undefined ? S.time : position;
        if (!S.duration || S.over || !S.ready) { return; }
        S.sent = t;
        App.History.save(S.file, S.crumbs, t, S.duration, S.at >= 0 ? S.files[S.at + 1] : null);
    }

    function toggle() {
        if (!S.ready) { return; }
        if (S.seeking || S.target !== null) { S.toggleLater = !S.toggleLater; return; }
        try { if (S.paused) { av().play(); } else { av().pause(); } } catch (e) { return; }
        S.paused = !S.paused;
        applyAudio();
        ui.center.style.display = S.paused ? 'block' : 'none';
        if (S.paused) { save(); }
        drawActions();
        reveal();
    }

    function jump(seconds) {
        var now = Date.now(), k;
        if (!S.ready || !S.duration) { return; }
        S.presses = now - S.pressed < 450 ? S.presses + 1 : 0;
        S.pressed = now;
        k = S.presses > 18 ? 6 : (S.presses > 7 ? 3 : 1);
        S.target = Math.max(0, Math.min(S.duration - 2000, (S.target !== null ? S.target : S.time) + seconds * 1000 * k));
        hideResume();
        progress();
        reveal();
        clearTimeout(S.later);
        S.later = setTimeout(commit, 450);
    }

    /* AVPlay не приймає нових команд, поки перемотує, тому запити йдуть по одному. */
    function commit() {
        var me = run, to;
        if (!S || !S.ready || S.over || S.seeking || S.target === null) { return; }
        to = S.target;
        S.seeking = true;
        busy(true);
        function done(ok) {
            if (me !== run || !S || !S.ready || S.over) { return; }
            S.seeking = false;
            if (ok) { S.time = to; } else { App.toast('Не вдалося перемотати відео'); }
            log(ok ? 'Перемотано' : 'Не перемоталося на ' + App.clock(to));
            if (S.target !== to) { commit(); return; }
            S.target = null;
            busy(false);
            progress();
            if (S.toggleLater) { S.toggleLater = false; toggle(); }
            applyAudio();
        }
        try { av().seekTo(Math.floor(to), function () { done(true); }, function () { done(false); }); } catch (e) { done(false); }
    }

    function release() {
        clearInterval(S.timer);
        clearInterval(S.count);
        clearTimeout(S.idle);
        clearTimeout(S.later);
        clearTimeout(S.subTimer);
        clearTimeout(S.asking);
        quiet(function () { av().stop(); });
        quiet(function () { av().close(); });
    }

    function leave() {
        log('Вийшли');
        App.Log.flush();
        if (S.ready && !S.over) { save(); }
        close();
    }

    function close() {
        run++;
        release();
        busy(false);
        S = null;
        document.body.className = '';
        quiet(function () { window.webapis.appcommon.setScreenSaver(window.webapis.appcommon.AppCommonScreenSaverState.SCREEN_SAVER_ON); });
        App.pop();
    }

    function goNext() {
        var f = S.follow, me = run;
        if (!f || S.advancing) { return; }
        clearInterval(S.count);
        S.advancing = true;
        /* пішли далі, отже, цю серію переглянуто, як у «Здибанці» */
        if (!S.over) { save(S.duration); }
        if (f.crumbs === S.crumbs) { open(f.file, f.crumbs, S.files); return; }
        App.Nas.folder(f.crumbs[f.crumbs.length - 1].key, function (err, data) {
            if (me === run && S) { open(f.file, f.crumbs, err ? [f.file] : data.files); }
        });
    }

    /*
     * Телевізор каже «кінець» і тоді, коли потік урвався посеред відео. Межа та сама, що й для «переглянуто»:
     * до неї відкриваємо відео знову з того ж місця, а якщо за 10 секунд воно там же й стало, кажемо про це.
     */
    function resume(t) {
        var stuck = S.cut !== undefined && t - S.cut < 10000, me = ++run;
        S.time = t;
        S.target = null;
        S.seeking = S.toggleLater = false;
        save();
        S.cut = t;
        S.opens = 0;
        log(stuck ? 'Знову обірвалося там само' : 'Обірвалося, відкриваємо далі');
        if (S.menu) { closeMenu(); }
        if (stuck) { fail(cutText(t)); return; }
        S.from = t;
        S.subAt = S.sub ? S.subs.indexOf(S.sub) : -1;
        S.paused = S.ready = false;
        ui.center.style.display = 'none';
        release();
        busy(true);
        drawActions();
        start(me);
    }

    function cutText(t) { return 'Відео обірвалося на ' + App.clock(t); }

    function ended() {
        var t = S.target !== null ? S.target : S.time, now = quiet(function () { return av().getCurrentTime(); });
        if (S.over) { return; }
        /* S.time відстає до чверті секунди, а сам AVPlay у цю мить часто каже нуль: беремо більше */
        if (S.target === null && now > t) { t = now; }
        if (S.ready && S.duration && t < S.duration * 0.95) { resume(t); return; }
        save(S.duration);
        log('Кінець');
        S.over = true;
        clearInterval(S.timer);
        busy(false);
        if (S.menu) { closeMenu(); }
        if (!S.follow) { close(); return; }
        var auto = App.store.get('autoplay') === 'on', end = Date.now() + 5000;
        card(auto ? 'Наступна серія через 5 с' : 'Наступна серія', S.follow.file.title, [
            { text: 'Дивитися', icon: 'play', go: goNext }, { text: auto ? 'Скасувати' : 'До папки', go: close }
        ]);
        if (auto) {
            S.count = setInterval(function () {
                var left = Math.ceil((end - Date.now()) / 1000);
                if (left <= 0) { clearInterval(S.count); goNext(); return; }
                App.setText(ui.cardHead, 'Наступна серія через ' + left + ' с');
            }, 250);
        }
    }

    function fail(text) {
        var name = S.file, list = [{ text: 'Спробувати ще раз', go: function () { open(name, S.crumbs, S.files); } }];
        log(text);
        /* витягли флешку чи зник диск: місце не губимо */
        if (S.time >= 5000) { save(); }
        S.ready = false;
        clearInterval(S.timer);
        busy(false);
        if (S.menu) { closeMenu(); }
        if (S.follow) { list.push({ text: 'Наступне відео', go: function () { S.over = true; goNext(); } }); }
        list.push({ text: 'Назад', go: close });
        card(text, S.file.title, list);
    }

    function card(head, title, list) {
        var row = App.el('div', 'card_row');
        App.clear(ui.card);
        ui.cardHead = App.el('span', '', head);
        ui.card.appendChild(ui.cardHead);
        ui.card.appendChild(App.el('strong', '', title));
        S.card = { i: 0, list: list.map(function (b) {
            var e = App.el('div', 'btn');
            if (b.icon) { e.appendChild(App.icon(b.icon, 30)); }
            e.appendChild(document.createTextNode(b.text));
            e.go = b.go;
            row.appendChild(e);
            return e;
        }) };
        ui.card.appendChild(row);
        S.card.list[0].classList.add('focus');
        ui.card.style.display = 'block';
        ui.el.classList.remove('idle');
    }

    /* ---------- Звук і субтитри ---------- */

    function tracks() {
        var info, p = av(), audio = [], text = [], want, i;
        if (!S || !S.ready) { return; }
        /* під час перемотки AVPlay не відповідає: спитаємо згодом */
        if (S.seeking) { S.asking = setTimeout(tracks, 300); return; }
        info = quiet(function () { return p.getTotalTrackInfo(); }) || [];
        for (i = 0; i < info.length; i++) {
            if (info[i].type === 'AUDIO') { audio.push(info[i]); }
            if (info[i].type === 'TEXT') { text.push(info[i]); }
        }
        function extra(t) { return quiet(function () { return JSON.parse(t.extra_info); }) || {}; }
        function track(t, n) {
            var x = extra(t), lang = x.language || x.track_lang || '', name = App.Lang.name(lang);
            return { index: t.index, lang: App.Lang.code(lang), label: 'Доріжка ' + (n + 1) + (name ? ': ' + name : ''), forced: false };
        }
        S.audio = audio.map(track);
        S.subs = (S.file.subs || []).map(function (s) {
            return { key: s.key, lang: s.lang, label: 'Файл' + (App.Lang.name(s.lang) || s.mark ? ': ' + (App.Lang.name(s.lang) || s.mark) : ' .srt'), forced: s.forced };
        }).concat(text.map(track));
        if (S.cut !== undefined) {
            /* той самий перегляд після обриву: звук і субтитри лишаються, які були */
            i = S.audioAt;
            S.audioAt = 0;
            if (i && S.audio[i]) { setAudio(i); }
            if (S.subs[S.subAt]) { setSubs(S.subs[S.subAt]); }
            drawActions();
            return;
        }
        want = App.store.get('audio');
        S.audioAt = 0;
        if (want && S.audio.length > 1 && S.audio[0].lang !== want) {
            for (i = 1; i < S.audio.length; i++) { if (S.audio[i].lang === want) { setAudio(i); break; } }
        }
        want = App.store.get('subs');
        info = S.subs.filter(function (s) { return s.lang === want; });
        if (want && info.length) { setSubs(info.filter(function (s) { return !s.forced; })[0] || info[0]); }
        drawActions();
    }

    function applyAudio() {
        var i = S.pendingAudio;
        if (i === undefined || S.paused || S.seeking) { return; }
        S.pendingAudio = undefined;
        setAudio(i);
    }

    function setAudio(i) {
        if (S.seeking || S.paused) { S.pendingAudio = i; return; }
        try { av().setSelectTrack('AUDIO', S.audio[i].index); S.audioAt = i; } catch (e) { App.toast('Телевізор не перемкнув звук'); }
    }

    function setSubs(s) {
        clearTimeout(S.subTimer);
        S.sub = s;
        S.cues = null;
        App.setText(ui.subs, '');
        if (!s) { return; }
        if (s.key) {
            App.Nas.bytes(s.key, function (err, buf) {
                if (!S || S.sub !== s) { return; }
                S.cues = err ? null : App.Subs.parse(App.Subs.decode(buf));
                if (!S.cues || !S.cues.length) { S.cues = null; App.toast('Не вдалося прочитати субтитри'); }
            });
            return;
        }
        quiet(function () { av().setSilentSubtitle(false); });
        try { av().setSelectTrack('TEXT', s.index); } catch (e) { App.toast('Телевізор не показав ці субтитри'); }
    }

    function embedded(ms, text) {
        if (!S.sub || S.sub.key) { return; }
        clearTimeout(S.subTimer);
        App.setText(ui.subs, App.Subs.plain(text));
        S.subTimer = setTimeout(function () { App.setText(ui.subs, ''); }, Math.max(500, Number(ms) || 3000));
    }

    /* ---------- Бокова панель: доріжки й «Далі в папці» ---------- */

    function openMenu(kind) {
        var m = { kind: kind, i: 0, rows: [], title: '' };
        clearTimeout(S.idle);
        if (kind === 'audio') {
            m.title = 'Звук';
            m.i = S.pendingAudio === undefined ? S.audioAt : S.pendingAudio;
            m.rows = S.audio.map(function (a, n) {
                return { text: a.label, on: n === m.i, go: function () { setAudio(n); App.store.set('audio', a.lang); closeMenu(); } };
            });
        } else if (kind === 'subs') {
            m.title = 'Субтитри';
            m.rows = [{ text: 'Вимкнено', on: !S.sub, go: function () { setSubs(null); App.store.set('subs', ''); closeMenu(); } }].concat(S.subs.map(function (s, n) {
                if (s === S.sub) { m.i = n + 1; }
                return { text: s.label, on: s === S.sub, go: function () { setSubs(s); App.store.set('subs', s.lang); closeMenu(); } };
            }));
        } else {
            m.title = 'Далі в папці';
            m.sub = (S.at + 1) + ' із ' + S.files.length;
            m.i = S.at + 1;
            m.rows = [{ check: true, text: 'Автоматично вмикати наступне', on: App.store.get('autoplay') === 'on', go: function () {
                App.store.set('autoplay', App.store.get('autoplay') === 'on' ? '' : 'on');
                m.rows[0].on = App.store.get('autoplay') === 'on';
                drawMenu();
            } }];
        }
        m.length = kind === 'queue' ? S.files.length + 1 : m.rows.length;
        S.menu = m;
        drawMenu();
        ui.panel.style.display = 'block';
    }

    function sameShow(a, b) {
        a = a.info || App.Name.file(a.path);
        b = b.info || App.Name.file(b.path);
        return a.episode !== null && b.episode !== null && a.title === b.title;
    }

    /* Черга може містити тисячі відео. Опис потрібен лише для видимих пунктів. */
    function menuRow(m, i) {
        var f, w, now;
        if (m.rows[i]) { return m.rows[i]; }
        f = S.files[i - 1];
        w = App.History.of(f);
        now = i - 1 === S.at;
        return {
            n: i, text: f.title, now: now, seen: !!(w && w.seen), at: !now && w && !w.done ? App.clock(w.position) : '',
            go: function () {
                if (now) { closeMenu(); return; }
                /* перейшли до пізнішої серії того самого серіалу: цю переглянуто, як і після кнопки «наступна» */
                save(i - 1 > S.at && sameShow(S.file, f) ? S.duration : undefined);
                open(f, S.crumbs, S.files);
            }
        };
    }

    function drawMenu() {
        var m = S.menu, h = App.el('div', 'panel_head', m.title), from, i, r, e;
        App.clear(ui.panel);
        if (m.sub) { h.appendChild(App.el('small', '', m.sub)); }
        ui.panel.appendChild(h);
        from = Math.max(0, Math.min(m.i - 4, m.length - 10));
        for (i = from; i < Math.min(m.length, from + 10); i++) {
            r = menuRow(m, i);
            e = App.el('div', 'panel_row' + (i === m.i ? ' focus' : '') + (r.seen ? ' seen' : '') + (r.now ? ' now' : ''));
            if (r.n) { e.appendChild(App.el('small', 'num', r.n)); }
            if (r.check) { e.appendChild(App.el('span', 'switch' + (r.on ? ' on' : ''))); }
            e.appendChild(App.el('span', 'text', r.text));
            if (r.now) { e.appendChild(App.icon('play', 28)); }
            else if (r.seen || (r.on && !r.check)) { e.appendChild(App.icon('check', 28)); }
            else if (r.at) { e.appendChild(App.el('small', 'at', r.at)); }
            ui.panel.appendChild(e);
        }
    }

    function closeMenu() {
        S.menu = null;
        ui.panel.style.display = 'none';
        reveal();
    }

    /* ---------- Пульт ---------- */

    function key(k) {
        var c, m;
        if (!S) { return; }
        if (k === 'stop') { leave(); return; }
        if (S.card) {
            c = S.card;
            if (k === 'back') { c.list[c.list.length - 1].go(); return; }
            if (k === 'ok' || k === 'play' || k === 'playpause') { c.list[c.i].go(); return; }
            if (k === 'left' || k === 'up') { c.i = Math.max(0, c.i - 1); }
            if (k === 'right' || k === 'down') { c.i = Math.min(c.list.length - 1, c.i + 1); }
            c.list.forEach(function (b, n) { App.toggle(b, 'focus', n === c.i); });
            return;
        }
        if (S.menu) {
            m = S.menu;
            if (k === 'back' || k === 'left') { closeMenu(); return; }
            if (k === 'ok') { menuRow(m, m.i).go(); return; }
            if (k === 'up') { m.i = Math.max(0, m.i - 1); }
            if (k === 'down') { m.i = Math.min(m.length - 1, m.i + 1); }
            if (k === 'up' || k === 'down') { drawMenu(); return; }
        }
        if (!S.ready && k !== 'back') { return; }
        if (k === 'playpause' || (k === 'play' && S.paused) || (k === 'pause' && !S.paused)) { toggle(); return; }
        if (k === 'ff' || k === 'rw') { jump(k === 'ff' ? 60 : -60); return; }
        if (k === 'back') { if (S.shown && !S.paused && S.ready) { hide(); } else { leave(); } return; }
        if (!S.shown) {
            if (k === 'left' || k === 'right') { reveal(0); jump(k === 'left' ? -10 : 10); }
            if (k === 'ok') { S.b = 0; reveal(1); toggle(); }
            if (k === 'up' || k === 'down') { S.b = 0; reveal(1); }
            return;
        }
        if (k === 'up') { S.row = 0; }
        if (k === 'down') { S.row = 1; }
        if (S.row === 0 && (k === 'left' || k === 'right')) { jump(k === 'left' ? -10 : 10); return; }
        if (S.row === 1 && k === 'left') { S.b = Math.max(0, S.b - 1); }
        if (S.row === 1 && k === 'right') { S.b = Math.min(S.buttons.length - 1, S.b + 1); }
        if (k === 'ok') { if (S.row === 0) { toggle(); } else { S.buttons[S.b].go(); } if (S && !S.menu && !S.card) { reveal(); } return; }
        mark();
        reveal();
    }

    return { open: open, suspend: function () { if (S) { leave(); } } };
}());
