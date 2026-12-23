/* Іконки «Здибанки» (24×24). */
App.icon = (function () {
    var F = 'fill="currentColor" stroke="none"', P = {
        play: '<path ' + F + ' d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l10.6-6.8a.8.8 0 0 0 0-1.4L9.2 4.5a.8.8 0 0 0-1.2.7z"/>',
        pause: '<rect ' + F + ' x="6" y="4.5" width="4" height="15" rx="1.2"/><rect ' + F + ' x="14" y="4.5" width="4" height="15" rx="1.2"/>',
        next: '<path ' + F + ' d="M6 5.5v13a.8.8 0 0 0 1.2.7L16 13a1.2 1.2 0 0 0 0-2L7.2 4.8A.8.8 0 0 0 6 5.5z"/><rect ' + F + ' x="16.4" y="5" width="2.6" height="14" rx="1"/>',
        volume: '<path d="M4 9h3.5L12 5v14l-4.5-4H4z"/><path d="M15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/>',
        subs: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M7 15h4M14 15h3M7 11.5h2M12 11.5h5"/>',
        list: '<path d="M4 6h16M4 12h10M4 18h7"/><path ' + F + ' d="M16 13.5v7l5.5-3.5z"/>',
        film: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7.5 5v14M16.5 5v14M3 9.7h4.5M3 14.3h4.5M16.5 9.7H21M16.5 14.3H21"/>',
        user: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20c1-4 4-5.5 7.5-5.5s6.5 1.5 7.5 5.5"/>',
        check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
        plus: '<path d="M12 5v14M5 12h14"/>',
        folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 10h18"/>',
        server: '<rect x="3.5" y="4" width="17" height="7" rx="2"/><rect x="3.5" y="13" width="17" height="7" rx="2"/><path d="M7.5 7.5h.1M7.5 16.5h.1"/>',
        usb: '<rect x="6.5" y="9" width="11" height="12.5" rx="2.2"/><path d="M8.8 9V3h6.4v6M11 6h.1M13 6h.1"/>',
        home: '<path d="M3.5 11.5L12 4l8.5 7.5"/><path d="M6 10v9.5h12V10M10 19.5v-5.5h4v5.5"/>',
        clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
        settings: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
        arrow: '<path d="M9 5l7 7-7 7"/>',
        search: '<circle cx="10" cy="10" r="6.8"/><path d="M15 15l6 6"/>',
        folderSolid: '<path ' + F + ' d="M2 7V6q0-2 2-2h5l2 2h9q2 0 2 2H2zm0 2h20v9q0 2-2 2H4q-2 0-2-2z"/>',
        restart: '<path d="M3.5 12a8.5 8.5 0 1 0 2.5-6L3.5 8.5"/><path d="M3.5 3.5v5h5"/>'
    };
    return function (name, size, cls) {
        var s = document.createElement('span');
        s.className = 'ico' + (cls ? ' ' + cls : '');
        s.innerHTML = '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + P[name] + '</svg>';
        return s;
    };
}());
