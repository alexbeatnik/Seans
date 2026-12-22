/* Телевізор 2015 року: лише ES5, без fetch, Promise і сучасного CSS. */
var App = window.App || {};

App.el = function (tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) { e.className = cls; }
    if (text !== undefined && text !== null) { e.appendChild(document.createTextNode(text)); }
    return e;
};

App.setText = function (e, text) {
    if (e.textContent !== text) { e.textContent = text; }
};

App.clear = function (e) {
    while (e.firstChild) { e.removeChild(e.firstChild); }
};

App.toggle = function (e, cls, on) {
    if (on) { e.classList.add(cls); } else { e.classList.remove(cls); }
};

App.two = function (n) { return (n < 10 ? '0' : '') + n; };

App.clock = function (ms) {
    var s = Math.max(0, Math.floor((ms || 0) / 1000));
    var h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
    s = s % 60;
    return h ? h + ':' + App.two(m) + ':' + App.two(s) : m + ':' + App.two(s);
};

App.minutes = function (ms) {
    var m = Math.round((ms || 0) / 60000);
    if (m < 60) { return m + ' хв'; }
    return Math.floor(m / 60) + ' год' + (m % 60 ? ' ' + (m % 60) + ' хв' : '');
};

/* Час на годиннику телевізора; new Date() на старих моделях може жити в іншому поясі. */
App.timeAt = function (ms) {
    var t, m;
    try { t = tizen.time.getCurrentDateTime(); } catch (e) { t = new Date(); }
    m = t.getHours() * 60 + t.getMinutes() + Math.round((ms || 0) / 60000);
    return App.two(Math.floor(m / 60) % 24) + ':' + App.two(m % 60);
};

/*
 * Обкладинка без жодного завантаження: колір серіалу чи фільму й напис.
 * Серія — великий номер, фільм — назва; bare — лише знак відтворення (назва стоїть поруч).
 */
App.cover = function (info, bare) {
    var e, n = 0, i, t = info.title, ep = info.episode !== null && info.episode !== undefined;
    for (i = 0; i < t.length; i++) { n = (n * 31 + t.charCodeAt(i)) % 9973; }
    e = App.el('span', 'thumb c' + n % 8);
    if (ep) {
        e.appendChild(App.el('span', 'cover_no', info.episode));
        e.appendChild(App.el('span', 'cover_of', info.season ? 'Сезон ' + info.season : 'Серія'));
    } else if (bare) { e.appendChild(App.icon('play', 72, 'cover_play')); }
    else { e.appendChild(App.el('span', 'cover_name' + (t.length > 34 ? ' long' : ''), t)); }
    return e;
};

App.store = {
    get: function (k) { try { return window.localStorage.getItem('hc.' + k) || ''; } catch (e) { return ''; } },
    set: function (k, v) {
        try {
            if (v) { window.localStorage.setItem('hc.' + k, v); } else { window.localStorage.removeItem('hc.' + k); }
        } catch (e) { /* сховище недоступне: працюємо до закриття апки */ }
    }
};

App.toast = function (text) {
    var t = document.getElementById('toast');
    App.setText(t, text);
    t.className = 'on';
    clearTimeout(App.toastTimer);
    App.toastTimer = setTimeout(function () { t.className = ''; }, 4000);
};
