/*
 * Підставний телевізор для тестів у браузері: плеєр AVPlay без відео, кнопки пульта на F-клавішах і службовий рядок угорі.
 * Рядок показує те, чого сценарій Manul сам не бачить: що виділено, що й звідки грає, скільки переліків прочитано й чи є помилки.
 */
(function () {
    var DURATION = 2100000, REMOTE = { F1: 403, F2: 415, F3: 19, F4: 413, F6: 417, F7: 412 };
    var state = 'NONE', listener = {}, file = '', at = 0, audio = 1, badSeek = false, lists = 0, problems = [], bar;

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

    /* Стани, у яких AVPlay приймає команду, за документацією Samsung */
    function need(name, states) {
        if (states.indexOf(state) >= 0) { return; }
        problem('AVPlay: ' + name + ' у стані ' + state);
        throw new Error(name);
    }

    window.webapis = { avplay: {
        open: function (url) { need('open', ['NONE', 'IDLE']); file = decodeURIComponent(url.replace(/^.*\//, '')); at = 0; audio = 1; state = 'IDLE'; },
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

    /* F8 дограти відео до кінця, F9 зламати або полагодити перемотку, F10 тримати ↓, доки не мине 3000 рядків, F11 «OK» і одразу «Назад» */
    window.addEventListener('keydown', function (e) {
        var code = REMOTE[e.key], i;
        if (e.key === 'F8') { at = DURATION; listener.onstreamcompleted(); }
        if (e.key === 'F9') { badSeek = !badSeek; }
        if (code) { remote(code); }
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
