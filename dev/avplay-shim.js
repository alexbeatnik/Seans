/* Лише для перевірки в браузері: AVPlay поверх <video> з тими ж обмеженнями станів, що в документації Samsung. */
(function () {
    var v, state = 'NONE', L = {}, seeking = false;
    var log = window.AVLOG = [];
    function need(name, states) {
        log.push(name);
        if (seeking && name !== 'stop' && name !== 'close') { bad(name + ' під час seekTo'); }
        if (states.indexOf(state) < 0) { bad(name + ' у стані ' + state); }
    }
    function bad(m) { (window.AVBAD = window.AVBAD || []).push(m); var e = new Error(m); e.name = 'InvalidStateError'; throw e; }
    window.webapis = { appcommon: { AppCommonScreenSaverState: { SCREEN_SAVER_OFF: 0, SCREEN_SAVER_ON: 1 }, setScreenSaver: function () {} }, avplay: {
        open: function (url) {
            need('open', ['NONE', 'IDLE']);
            v = document.createElement('video');
            v.muted = true;
            v.src = url;
            v.style.cssText = 'position:absolute;left:0;top:0;width:1920px;height:1080px;background:#000;z-index:-1';
            document.body.insertBefore(v, document.body.firstChild);
            v.onended = function () { if (L.onstreamcompleted) { L.onstreamcompleted(); } };
            v.onerror = function () { if (L.onerror) { L.onerror('PLAYER_ERROR_NOT_SUPPORTED_FILE'); } };
            state = 'IDLE';
        },
        setListener: function (l) { L = l; },
        setDisplayRect: function () { need('setDisplayRect', ['IDLE', 'READY', 'PLAYING', 'PAUSED']); },
        setDisplayMethod: function () { need('setDisplayMethod', ['IDLE', 'READY', 'PLAYING', 'PAUSED']); },
        prepareAsync: function (ok, no) {
            need('prepareAsync', ['IDLE']);
            var me = v;
            function go() { if (me === v && state === 'IDLE') { state = 'READY'; ok(); } }
            if (v.readyState >= 2) { setTimeout(go, 50); } else { v.oncanplay = go; }
            v.onerror = function () { if (me === v) { no({ name: 'PLAYER_ERROR_NOT_SUPPORTED_FILE' }); } };
        },
        play: function () { need('play', ['READY', 'PLAYING', 'PAUSED']); v.play(); state = 'PLAYING'; },
        pause: function () { need('pause', ['PLAYING']); v.pause(); state = 'PAUSED'; },
        stop: function () { need('stop', ['NONE', 'IDLE', 'READY', 'PLAYING', 'PAUSED']); if (v) { v.pause(); } seeking = false; if (state !== 'NONE') { state = 'IDLE'; } },
        close: function () { need('close', ['NONE', 'IDLE']); if (v) { v.onerror = v.onended = null; v.removeAttribute('src'); v.load(); v.parentNode.removeChild(v); v = null; } state = 'NONE'; },
        getState: function () { return state; },
        getDuration: function () { need('getDuration', ['READY', 'PLAYING', 'PAUSED']); return Math.floor(v.duration * 1000); },
        getCurrentTime: function () { return v ? Math.floor(v.currentTime * 1000) : 0; },
        seekTo: function (ms, ok) {
            need('seekTo', ['IDLE', 'READY', 'PLAYING', 'PAUSED']);
            log.push('seek:' + ms);
            seeking = true;
            v.currentTime = ms / 1000;
            var me = v;
            setTimeout(function () { if (me === v) { seeking = false; if (ok) { ok(); } } }, 350);
        },
        getTotalTrackInfo: function () {
            need('getTotalTrackInfo', ['READY', 'PLAYING', 'PAUSED']);
            return [{ index: 0, type: 'VIDEO', extra_info: '{}' }, { index: 1, type: 'AUDIO', extra_info: '{"language":"ukr"}' }, { index: 2, type: 'AUDIO', extra_info: '{"language":"eng"}' }];
        },
        setSelectTrack: function (type, i) { need('setSelectTrack', ['PLAYING'].concat(type === 'TEXT' ? 'PAUSED' : [])); log.push('track:' + type + i); },
        setSilentSubtitle: function () {}
    } };
}());
