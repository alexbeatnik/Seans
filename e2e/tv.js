/*
 * Підставний телевізор для тестів у браузері: плеєр AVPlay без відео, флешки, кнопки пульта на F-клавішах і службовий рядок угорі.
 * Рядок показує те, чого сценарій Manul сам не бачить: що виділено, що й звідки грає, скільки переліків прочитано й чи є помилки.
 */
(function () {
    var DURATION = 2100000, blind = false, REMOTE = { F1: 403, F2: 415, F3: 19, F4: 413, F6: 417, F7: 412 };
    var state = 'NONE', listener = {}, file = '', at = 0, audio = 1, badSeek = false, deaf = 0, lists = 0, problems = [], fromUsb = false, bar;

    function problem(text) { if (problems.indexOf(text) < 0) { problems.push(text); } }
    window.addEventListener('error', function (e) {
        /* <object> плеєра в звичайному браузері не працює, і це не помилка */
        if (e.target.tagName !== 'OBJECT') { problem(e.message || 'не завантажився ' + (e.target.src || e.target.href)); }
    }, true);

    if (/[?&]seed=broken/.test(location.search)) {
        localStorage.setItem('hc.w.bad1', '{');
        localStorage.setItem('hc.w.bad2', '{}');
        localStorage.setItem('hc.w.bad3', 'null');
    }

    var open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
        if (url.indexOf('/list/') > 0) { lists++; }
        return open.apply(this, arguments);
    };

    /* ---------- Флешки: ?usb=a, ?usb=ab або ?usb=ba (ті самі дві, але телевізор побачив їх в іншому порядку) ---------- */

    var GB = 1073741824, plugged = ((/[?&]usb=([ab]+)/.exec(location.search) || [])[1] || '').split('').filter(Boolean), STICKS = {
        a: {
            '': ['.device_info_aaaa-1', 'Фільми/', 'Вечір (2018).mp4', 'Вечір (2018).uk.srt', 'Концерт 100% #1 чи ні?.mkv', 'нотатки.txt'],
            '/Фільми': ['Довга дорога (2015).mkv', '!', 'Біла ніч (2016).mkv', 'Старе/'],
            '/Фільми/Старе': ['Німе кіно (1925).avi']
        },
        b: { '': ['.device_info_bbbb-2', 'Берег/'], '/Берег': ['Берег.S01E1.mkv', 'Берег.S01E2.mkv'] }
    };
    function mount(i) { return 'sd' + 'abc'.charAt(i) + '1'; }

    function node(stick, label, way) {
        var dir = STICKS[stick][way], name = way.split('/').pop();
        return {
            name: name, isDirectory: !!dir, fileSize: dir ? undefined : (/\.srt$/.test(name) ? 90 : 5 * GB),
            toURI: function () { return 'file:///opt/storage/usb/' + label.replace('removable_', '') + way; },
            listFiles: function (ok) {
                setTimeout(function () {
                    ok(dir.map(function (n) {
                        if (n === '!') { return { get name() { throw new Error('IOError'); } }; }
                        return node(stick, label, way + '/' + n.replace('/', ''));
                    }));
                }, 20);
            },
            openStream: function (mode, ok) {
                var text = unescape(encodeURIComponent('1\n00:00:00,000 --> 00:30:00,000\nСубтитри з флешки\n'));
                ok({ readBytes: function () { return text.split('').map(function (c) { return c.charCodeAt(0); }); }, close: function () {} });
            }
        };
    }

    /* 'removable_sda1/Фільми' → файл, папка або null */
    function entry(way) {
        var m = /^removable_sd([abc])1(.*)$/.exec(way), stick = m && plugged['abc'.indexOf(m[1])], up;
        if (!stick) { return null; }
        up = STICKS[stick][m[2].replace(/\/[^\/]*$/, '')] || [];
        return STICKS[stick][m[2]] || up.indexOf(m[2].split('/').pop()) >= 0 ? node(stick, way.slice(0, 14), m[2]) : null;
    }

    window.tizen = { filesystem: {
        listStorages: function (ok) {
            setTimeout(function () {
                ok([{ label: 'internal0', type: 'INTERNAL', state: 'MOUNTED' }].concat(plugged.map(function (s, i) {
                    return { label: 'removable_' + mount(i), type: 'EXTERNAL', state: 'MOUNTED' };
                })));
            }, 20);
        },
        resolve: function (way, ok, no) {
            setTimeout(function () { var f = entry(way); if (f) { ok(f); } else { no({ name: 'NotFoundError' }); } }, 20);
        }
    } };

    /* Стани, у яких AVPlay приймає команду, за документацією Samsung */
    function need(name, states) {
        if (states.indexOf(state) >= 0) { return; }
        problem('AVPlay: ' + name + ' у стані ' + state);
        throw new Error(name);
    }

    window.webapis = { avplay: {
        open: function (url) {
            var local = /^file:\/\/\/opt\/storage\/usb\/(.*)$/.exec(url);
            need('open', ['NONE', 'IDLE']);
            if (local && !entry('removable_' + local[1])) { problem('AVPlay: немає файлу ' + url); throw new Error('PLAYER_ERROR_NONE'); }
            file = local ? local[1].split('/').pop() : decodeURIComponent(url.replace(/^.*\//, ''));
            fromUsb = !!local;
            at = 0;
            audio = 1;
            state = 'IDLE';
            blind = deaf > 0;
            if (blind) { deaf--; }
        },
        setListener: function (l) { listener = l; },
        setDisplayRect: function () { need('setDisplayRect', ['IDLE', 'READY', 'PLAYING', 'PAUSED']); },
        setDisplayMethod: function () {},
        prepareAsync: function (ok, no) {
            var me = file;
            need('prepareAsync', ['IDLE']);
            setTimeout(function () {
                if (state !== 'IDLE' || me !== file) { return; }
                if (/зіпсоване/i.test(me)) { no({ name: 'PLAYER_ERROR_NOT_SUPPORTED_FILE' }); return; }
                state = 'READY';
                ok();
            }, 30);
        },
        play: function () { need('play', ['READY', 'PLAYING', 'PAUSED']); state = 'PLAYING'; },
        pause: function () { need('pause', ['PLAYING']); state = 'PAUSED'; },
        stop: function () { state = state === 'NONE' ? 'NONE' : 'IDLE'; },
        close: function () { need('close', ['NONE', 'IDLE']); state = 'NONE'; file = ''; },
        getDuration: function () { need('getDuration', ['READY', 'PLAYING', 'PAUSED']); return DURATION; },
        /* час сам не йде: інакше тести залежали б від швидкості комп'ютера */
        getCurrentTime: function () { return at; },
        seekTo: function (ms, ok, no) {
            var me = file;
            need('seekTo', ['IDLE', 'READY', 'PLAYING', 'PAUSED']);
            if (blind) { throw { name: 'PLAYER_ERROR_INVALID_STATE' }; }
            setTimeout(function () {
                if (me !== file) { return; }
                if (badSeek) { no(); return; }
                at = ms;
                ok();
            }, 30);
        },
        getTotalTrackInfo: function () {
            need('getTotalTrackInfo', ['READY', 'PLAYING', 'PAUSED']);
            return [{ index: 0, type: 'VIDEO', extra_info: '{}' }, { index: 1, type: 'AUDIO', extra_info: '{"language":"ukr"}' }, { index: 2, type: 'AUDIO', extra_info: '{"language":"eng"}' }];
        },
        setSelectTrack: function (type, i) { need('setSelectTrack', ['PLAYING']); if (type === 'AUDIO') { audio = i; } }
    } };

    function remote(code) {
        var press = new Event('keydown', { bubbles: true, cancelable: true });
        press.keyCode = code;
        document.dispatchEvent(press);
    }

    /* F8 дограти відео до кінця, Shift+F8 урвати потік посеред відео: телевізор і тоді каже «кінець». F9 зламати або полагодити перемотку, Shift+F9 два наступні відкриття без перемотки, як буває з AVI, F10 тримати ↓, доки не мине 3000 рядків, F11 «OK» і одразу «Назад», F12 витягти або вставити першу флешку */
    window.addEventListener('keydown', function (e) {
        var code = REMOTE[e.key], i;
        if (e.key === 'F8') { if (!e.shiftKey) { at = DURATION; } listener.onstreamcompleted(); }
        if (e.key === 'F9') { if (e.shiftKey) { deaf = 2; } else { badSeek = !badSeek; } }
        if (code) { remote(code); }
        if (e.key === 'F12') {
            e.preventDefault();
            plugged = plugged.length ? [] : ['a'];
            if (fromUsb && state === 'PLAYING' && !plugged.length) { listener.onerror('PLAYER_ERROR_INVALID_OPERATION'); }
        }
        if (e.key === 'F11') { e.preventDefault(); remote(13); remote(27); }
        if (e.key === 'F10') {
            e.preventDefault();
            for (i = 0; i < 3000; i++) { remote(40); check(focused()); }
        }
    });

    /* Картка й меню плеєра лежать поверх кнопок, а закриті лишаються в документі невидимими */
    function focused() {
        return [].filter.call(document.querySelectorAll('.pl_card .focus, .panel_row.focus'), function (e) { return e.getClientRects().length; })[0] ||
            document.querySelector('.focus');
    }

    /* ---------- Правила, які мають справджуватися на кожному екрані ---------- */

    function check(focus) {
        var rows = document.querySelectorAll('.video').length, menu = document.querySelectorAll('.panel_row').length, all = document.querySelectorAll('.pl_btn'), box, view, ends;
        if (rows > 11) { problem('забагато рядків у переліку: ' + rows); }
        if (menu > 10) { problem('забагато рядків у меню: ' + menu); }
        if (focus) {
            box = focus.getBoundingClientRect();
            view = document.querySelector('.view');
            view = view && view.contains(focus) ? view.getBoundingClientRect() : { top: 0, bottom: 1080 };
            if (box.top < view.top - 8 || box.bottom > view.bottom + 8 || box.left < 0 || box.right > 1920) { problem('виділене поза екраном: ' + focus.textContent); }
        }
        ends = document.querySelector('.pl_ends');
        if (all.length && ends && ends.textContent && all[all.length - 1].getBoundingClientRect().right > ends.getBoundingClientRect().left) { problem('кнопки плеєра налізли на час'); }
    }

    function clock(ms) { var s = Math.floor(ms / 1000); return Math.floor(s / 60) + ':' + ('0' + s % 60).slice(-2); }
    function show() {
        var focus = focused(), watch = document.querySelector('.pl_clock'), text;
        check(focus);
        text = [
            'Виділено: ' + (focus ? (focus.textContent || focus.placeholder || focus.name || focus.className).replace(/\s+/g, ' ') : 'нічого'),
            { NONE: 'Плеєр вимкнено', IDLE: 'Готується ', READY: 'Готове ', PLAYING: 'Грає ', PAUSED: 'Пауза ' }[state] + file,
            state === 'NONE' ? '' : 'Доріжка звуку ' + audio + ' з місця ' + clock(at),
            state === 'NONE' || !watch ? '' : 'Годинник ' + watch.textContent,
            'Прочитано переліків: ' + lists,
            problems.length ? 'ПОМИЛКА: ' + problems.join('; ') : 'Помилок немає'
        ].filter(Boolean).join(' | ');
        if (bar.textContent !== text) { bar.textContent = text; }
    }

    document.addEventListener('DOMContentLoaded', function () {
        bar = document.createElement('div');
        bar.style.cssText = 'position:fixed;left:50%;top:4px;width:1400px;margin-left:-700px;text-align:center;font:18px/22px Arial;color:#9f9;z-index:99;pointer-events:none';
        document.body.appendChild(bar);
        setInterval(show, 40);
        show();
    });
}());
