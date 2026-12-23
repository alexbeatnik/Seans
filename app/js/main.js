/* Стек екранів і пульт. */
(function () {
    var KEYS = {
        37: 'left', 38: 'up', 39: 'right', 40: 'down', 13: 'ok', 10009: 'back', 27: 'back', 415: 'play', 19: 'pause',
        10252: 'playpause', 413: 'stop', 417: 'ff', 412: 'rw', 403: 'red'
    };
    var stage = document.getElementById('stage'), stack = [], leaving = 0;

    App.top = function () { return stack[stack.length - 1]; };

    function draw() {
        var s = App.top();
        while (stage.firstChild) { stage.removeChild(stage.firstChild); }
        stage.appendChild(s.el);
        if (s.show) { s.show(); }
    }

    App.push = function (s) {
        var last = App.top();
        if (last && last.hide) { last.hide(); }
        stack.push(s);
        draw();
    };
    App.reset = function (s) {
        stack.forEach(function (old) { if (old.hide) { old.hide(); } });
        stack = [s];
        draw();
    };
    App.pop = function () {
        if (stack.length > 1) {
            if (App.top().hide) { App.top().hide(); }
            stack.pop();
            draw();
            return;
        }
        if (Date.now() - leaving < 4000) {
            try { tizen.application.getCurrentApplication().exit(); } catch (e) { /* не телевізор */ }
            return;
        }
        leaving = Date.now();
        App.toast('Натисніть «Назад» ще раз, щоб вийти');
    };

    document.addEventListener('keydown', function (e) {
        var k = KEYS[e.keyCode], input = document.activeElement && document.activeElement.tagName === 'INPUT' ? document.activeElement : null;
        if (input) {
            /* 65376 «Готово» і 65385 «Скасувати» на екранній клавіатурі Samsung */
            if (k !== 'ok' && k !== 'back' && k !== 'up' && k !== 'down' && e.keyCode !== 65376 && e.keyCode !== 65385) { return; }
            input.blur();
            e.preventDefault();
            /* ввели, отже, далі наступне поле */
            if (k === 'ok' || k === 'down' || e.keyCode === 65376) { App.top().key('down'); } else if (k === 'up') { App.top().key('up'); }
            return;
        }
        if (!k || !App.top()) { return; }
        e.preventDefault();
        App.top().key(k);
    });

    document.addEventListener('visibilitychange', function () { if (document.hidden) { App.Player.suspend(); } });

    ['MediaPlay', 'MediaPause', 'MediaPlayPause', 'MediaStop', 'MediaFastForward', 'MediaRewind', 'ColorF0Red'].forEach(function (name) {
        try { tizen.tvinputdevice.registerKey(name); } catch (e) { /* на цьому пульті такої кнопки немає */ }
    });

    function clock() { App.setText(document.getElementById('clock'), App.timeAt(0)); }
    setInterval(clock, 10000);
    clock();

    function version() { try { return tizen.application.getAppInfo().version; } catch (e) { return 'без телевізора'; } }

    App.Nas.init();
    App.History.init();
    App.Usb.init(App.usbChanged);
    App.start();
    App.Log.add('Сеанс ' + version() + ' запущено');
}());
