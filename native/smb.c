#include "smb.h"
#include "hash.h"
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

#define WAIT_MS 15000
#define PROBE_MS 2500
#define TX_MAX 4096
#define HDR 64

enum { NEGOTIATE = 0, SESSION_SETUP = 1, TREE_CONNECT = 3, CREATE = 5, CLOSE = 6, READ = 8, WRITE = 9, QUERY_DIRECTORY = 14 };

#define ST_PENDING 0x00000103u
#define ST_BUFFER_OVERFLOW 0x80000005u
#define ST_NO_MORE_FILES 0x80000006u
#define ST_END_OF_FILE 0xC0000011u
#define ST_MORE_PROCESSING 0xC0000016u

/* ---------- Байти й рядки ---------- */

static void p16(uint8_t *p, uint32_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); }
static void p32(uint8_t *p, uint32_t v) { p16(p, v); p16(p + 2, v >> 16); }
static void p64(uint8_t *p, uint64_t v) { p32(p, (uint32_t)v); p32(p + 4, (uint32_t)(v >> 32)); }
static uint32_t g16(const uint8_t *p) { return p[0] | (uint32_t)p[1] << 8; }
static uint32_t g32(const uint8_t *p) { return g16(p) | g16(p + 2) << 16; }
static uint64_t g64(const uint8_t *p) { return g32(p) | (uint64_t)g32(p + 4) << 32; }

/* UTF-8 → UTF-16LE. Повертає довжину в байтах або -1, якщо не вміщується чи рядок зіпсований. */
static int to16(const char *in, uint8_t *out, int cap) {
    const uint8_t *s = (const uint8_t *)in;
    int n = 0, more;
    uint32_t c;
    while (*s) {
        c = *s++;
        if (c < 0x80) { more = 0; }
        else if (c >= 0xC2 && c < 0xE0) { c &= 0x1F; more = 1; }
        else if (c >= 0xE0 && c < 0xF0) { c &= 0x0F; more = 2; }
        else if (c >= 0xF0 && c < 0xF5) { c &= 0x07; more = 3; }
        else { return -1; }
        while (more--) {
            if ((*s & 0xC0) != 0x80) { return -1; }
            c = c << 6 | (*s++ & 0x3F);
        }
        if (n + 4 > cap) { return -1; }
        if (c >= 0x10000) {
            c -= 0x10000;
            p16(out + n, 0xD800 | c >> 10);
            p16(out + n + 2, 0xDC00 | (c & 0x3FF));
            n += 4;
        } else { p16(out + n, c); n += 2; }
    }
    return n;
}

/* UTF-16LE → UTF-8; out має вміщати units * 3 + 1 байтів. */
static void to8(const uint8_t *in, size_t units, char *out) {
    uint8_t *o = (uint8_t *)out;
    size_t i;
    uint32_t c, d;
    for (i = 0; i < units; i++) {
        c = g16(in + i * 2);
        if (!c) { break; }
        if (c >= 0xD800 && c < 0xE000) {
            d = i + 1 < units ? g16(in + i * 2 + 2) : 0;
            if (c < 0xDC00 && d >= 0xDC00 && d < 0xE000) { c = 0x10000 + ((c & 0x3FF) << 10 | (d & 0x3FF)); i++; }
            else { c = 0xFFFD; }
        }
        if (c < 0x80) { *o++ = (uint8_t)c; }
        else if (c < 0x800) { *o++ = (uint8_t)(0xC0 | c >> 6); *o++ = (uint8_t)(0x80 | (c & 0x3F)); }
        else if (c < 0x10000) { *o++ = (uint8_t)(0xE0 | c >> 12); *o++ = (uint8_t)(0x80 | (c >> 6 & 0x3F)); *o++ = (uint8_t)(0x80 | (c & 0x3F)); }
        else { *o++ = (uint8_t)(0xF0 | c >> 18); *o++ = (uint8_t)(0x80 | (c >> 12 & 0x3F)); *o++ = (uint8_t)(0x80 | (c >> 6 & 0x3F)); *o++ = (uint8_t)(0x80 | (c & 0x3F)); }
    }
    *o = 0;
}

/* NTLM рахує логін великими літерами: латиниця й кирилиця. */
static void upper16(uint8_t *p, int len) {
    int i;
    uint32_t c;
    for (i = 0; i + 1 < len; i += 2) {
        c = g16(p + i);
        if ((c >= 'a' && c <= 'z') || (c >= 0xE0 && c <= 0xFE && c != 0xF7) || (c >= 0x430 && c <= 0x44F)) { c -= 32; }
        else if (c >= 0x450 && c <= 0x45F) { c -= 80; }
        else if (c == 0x491) { c = 0x490; }
        p16(p + i, c);
    }
}

/* ---------- Мережа ---------- */

static int ready(const smb *s, short what) {
    struct pollfd p;
    p.fd = s->fd;
    p.events = what;
    p.revents = 0;
    return poll(&p, 1, s->wait) > 0;
}

static int send_all(smb *s, const uint8_t *p, size_t len) {
    ssize_t n;
    while (len) {
        if (!ready(s, POLLOUT)) { return SMB_ENET; }
        n = send(s->fd, p, len, 0);
        if (n < 0 && errno == EINTR) { continue; }
        if (n <= 0) { return SMB_ENET; }
        p += n;
        len -= (size_t)n;
    }
    return SMB_OK;
}

static int recv_all(smb *s, uint8_t *p, size_t len) {
    ssize_t n;
    while (len) {
        if (!ready(s, POLLIN)) { return SMB_ENET; }
        n = recv(s->fd, p, len, 0);
        if (n < 0 && errno == EINTR) { continue; }
        if (n <= 0) { return SMB_ENET; }
        p += n;
        len -= (size_t)n;
    }
    return SMB_OK;
}

static int dial(const char *host, int port) {
    struct sockaddr_in a;
    struct addrinfo hint, *found = 0;
    int fd, on = 1;
    memset(&a, 0, sizeof a);
    a.sin_family = AF_INET;
    a.sin_port = htons((uint16_t)port);
    if (inet_pton(AF_INET, host, &a.sin_addr) != 1) {
        memset(&hint, 0, sizeof hint);
        hint.ai_family = AF_INET;
        hint.ai_socktype = SOCK_STREAM;
        if (getaddrinfo(host, 0, &hint, &found) || !found) { return -1; }
        a.sin_addr = ((struct sockaddr_in *)(void *)found->ai_addr)->sin_addr;
        freeaddrinfo(found);
    }
    fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) { return -1; }
    if (connect(fd, (struct sockaddr *)&a, sizeof a)) { close(fd); return -1; }
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &on, sizeof on);
    return fd;
}

/* ---------- Запит і відповідь ---------- */

/* Одна відповідь у s->rx (без чотирьох байтів довжини). */
static int receive(smb *s) {
    uint8_t len4[4], *more;
    size_t len;
    if (recv_all(s, len4, 4)) { return SMB_ENET; }
    len = (size_t)len4[1] << 16 | (size_t)len4[2] << 8 | len4[3];
    if (len4[0] || len < HDR + 2) { return SMB_ENET; }
    if (len > s->rxcap) {
        more = realloc(s->rx, len);
        if (!more) { return SMB_EOTHER; }
        s->rx = more;
        s->rxcap = len;
    }
    s->rxlen = len;
    if (recv_all(s, s->rx, len)) { return SMB_ENET; }
    if (memcmp(s->rx, "\xfeSMB", 4)) { return SMB_ENET; }
    return SMB_OK;
}

static int explain(uint32_t st) {
    switch (st) {
    case 0xC000006Du: case 0xC000006Au: case 0xC0000064u: case 0xC0000072u: case 0xC000006Eu:
    case 0xC0000071u: case 0xC0000234u: case 0xC0000193u: case 0xC0000224u: return SMB_EAUTH;
    case 0xC0000022u: return SMB_EDENIED;
    case 0xC00000CCu: return SMB_ESHARE;
    case 0xC0000034u: case 0xC000003Au: case 0xC000000Fu: case 0xC0000103u: case 0xC0000033u: case 0xC000003Bu: return SMB_ENOENT;
    /* сесію закрито або файл уже недійсний: допоможе нове з'єднання */
    case 0xC0000203u: case 0xC000035Cu: case 0xC00000C9u: case 0xC0000128u: return SMB_ENET;
    default: return SMB_EOTHER;
    }
}

/*
 * pkt: 4 байти довжини, 64 заголовка, далі тіло; len — довжина тіла. pages — на скільки шматків по 64 КБ
 * розрахований запит. Повертає помилку мережі; що відповів NAS, лежить у s->status.
 */
static int call(smb *s, int cmd, uint8_t *pkt, size_t len, uint32_t pages) {
    uint8_t *h = pkt + 4, mac[32];
    uint64_t mid = s->mid;
    uint32_t total = (uint32_t)(HDR + len);
    int err;
    if (pages < 1) { pages = 1; }
    pkt[0] = 0;
    pkt[1] = (uint8_t)(total >> 16);
    pkt[2] = (uint8_t)(total >> 8);
    pkt[3] = (uint8_t)total;
    memset(h, 0, HDR);
    memcpy(h, "\xfeSMB", 4);
    p16(h + 4, HDR);
    p16(h + 6, s->dialect > 0x0202 ? pages : 0);
    p16(h + 12, (uint32_t)cmd);
    p16(h + 14, 32);
    p64(h + 24, mid);
    p32(h + 36, s->tid);
    p64(h + 40, s->sid);
    if (s->sign) {
        p32(h + 16, 8);
        hmac_sha256(s->key, 16, h, total, mac);
        memcpy(h + 48, mac, 16);
    }
    s->mid += pages;
    s->credits = s->credits > pages ? s->credits - pages : 0;
    err = send_all(s, pkt, 4 + total);
    while (!err) {
        err = receive(s);
        if (err) { break; }
        s->credits += g16(s->rx + 14);
        s->status = g32(s->rx + 8);
        if (g64(s->rx + 24) == mid && s->status != ST_PENDING) { return SMB_OK; }
    }
    return err;
}

/* Те саме, але й відмова NAS стає помилкою. */
static int ask(smb *s, int cmd, uint8_t *pkt, size_t len) {
    int err = call(s, cmd, pkt, len, 1);
    return err ? err : (s->status ? explain(s->status) : SMB_OK);
}

/* Чи вміщується у відповідь шматок [off, off + len) */
static int fits(const smb *s, size_t off, size_t len) { return off <= s->rxlen && len <= s->rxlen - off; }

/* ---------- Вхід ---------- */

static int hello(smb *s) {
    uint8_t pkt[4 + HDR + 40] = { 0 }, *b = pkt + 4 + HDR;
    int err;
    p16(b, 36);
    p16(b + 2, 2);
    p16(b + 4, 1);
    b[12] = 'H'; b[13] = 'C';
    p16(b + 36, 0x0202);
    p16(b + 38, 0x0210);
    err = ask(s, NEGOTIATE, pkt, 40);
    if (err) { return err; }
    if (!fits(s, HDR, 64)) { return SMB_EOTHER; }
    b = s->rx + HDR;
    s->dialect = (uint16_t)g16(b + 4);
    s->must_sign = (b[2] & 2) != 0;
    s->max_read = g32(b + 32);
    if (s->dialect != 0x0202 && s->dialect != 0x0210) { return SMB_EOTHER; }
    if (s->max_read < 4096) { s->max_read = 65536; }
    return SMB_OK;
}

/* Довжина DER: тут до 65535 */
static size_t der(uint8_t *out, uint8_t tag, size_t len) {
    out[0] = tag;
    if (len < 128) { out[1] = (uint8_t)len; return 2; }
    out[1] = 0x82;
    out[2] = (uint8_t)(len >> 8);
    out[3] = (uint8_t)len;
    return 4;
}

static size_t der_size(size_t len) { return len < 128 ? 2 : 4; }

/* NTLM усередині SPNEGO, як того чекають Samba й Windows. */
static int session_setup(smb *s, const uint8_t *ntlm, size_t len, int first) {
    static const uint8_t spnego[] = { 0x06, 0x06, 0x2b, 0x06, 0x01, 0x05, 0x05, 0x02 };
    static const uint8_t mechs[] = { 0xa0, 0x0e, 0x30, 0x0c, 0x06, 0x0a, 0x2b, 0x06, 0x01, 0x04, 0x01, 0x82, 0x37, 0x02, 0x02, 0x0a };
    uint8_t pkt[TX_MAX] = { 0 }, *b = pkt + 4 + HDR, *o = b + 24;
    size_t octets = der_size(len) + len, tagged = der_size(octets) + octets, seq, total;
    if (len > TX_MAX - 256) { return SMB_EOTHER; }
    if (first) {
        seq = sizeof mechs + tagged;
        total = der_size(seq) + seq;
        o += der(o, 0x60, sizeof spnego + der_size(total) + total);
        memcpy(o, spnego, sizeof spnego);
        o += sizeof spnego;
        o += der(o, 0xa0, total);
        o += der(o, 0x30, seq);
        memcpy(o, mechs, sizeof mechs);
        o += sizeof mechs;
    } else {
        o += der(o, 0xa1, der_size(tagged) + tagged);
        o += der(o, 0x30, tagged);
    }
    o += der(o, 0xa2, octets);
    o += der(o, 0x04, len);
    memcpy(o, ntlm, len);
    o += len;
    p16(b, 25);
    b[3] = 1;
    p16(b + 12, HDR + 24);
    p16(b + 14, (uint32_t)(o - (b + 24)));
    return call(s, SESSION_SETUP, pkt, (size_t)(o - b), 1);
}

static void field(uint8_t *msg, int at, size_t *end, const uint8_t *data, size_t len) {
    p16(msg + at, (uint32_t)len);
    p16(msg + at + 2, (uint32_t)len);
    p32(msg + at + 4, (uint32_t)*end);
    memcpy(msg + *end, data, len);
    *end += len;
}

static void random_bytes(uint8_t *p, size_t n) {
    struct timeval t;
    size_t i;
    int fd = open("/dev/urandom", O_RDONLY);
    ssize_t got = fd >= 0 ? read(fd, p, n) : -1;
    if (fd >= 0) { close(fd); }
    if (got == (ssize_t)n) { return; }
    gettimeofday(&t, 0);
    srand((unsigned)(t.tv_sec ^ t.tv_usec));
    for (i = 0; i < n; i++) { p[i] = (uint8_t)(rand() >> 7); }
}

#define FLAGS 0xA0888215u /* Unicode, NTLM, підпис, розширена безпека, адресат, 128 і 56 біт */

/* Починає вхід. *in — повідомлення NTLM з викликом NAS, *info — те, що NAS розповів про себе. */
static int challenge(smb *s, const uint8_t **in, const uint8_t **info, size_t *infolen) {
    uint8_t first[32] = { 0 };
    const uint8_t *p = 0;
    size_t i, room;
    int err;
    memcpy(first, "NTLMSSP", 8);
    p32(first + 8, 1);
    p32(first + 12, FLAGS);
    err = session_setup(s, first, sizeof first, 1);
    if (err) { return err; }
    if (s->status != ST_MORE_PROCESSING) { return s->status ? explain(s->status) : SMB_EOTHER; }
    s->sid = g64(s->rx + 40);
    /* повідомлення NTLM лежить усередині обгортки */
    for (i = HDR; i + 48 <= s->rxlen; i++) {
        if (!memcmp(s->rx + i, "NTLMSSP", 8) && g32(s->rx + i + 8) == 2) { p = s->rx + i; break; }
    }
    if (!p) { return SMB_EOTHER; }
    room = s->rxlen - i;
    *infolen = g16(p + 40);
    if (g32(p + 44) > room || *infolen > room - g32(p + 44)) { return SMB_EOTHER; }
    *in = p;
    *info = p + g32(p + 44);
    return SMB_OK;
}

static int login(smb *s, const char *user, const char *pass) {
    uint8_t msg[2048] = { 0 }, u16[512], d16[256], up[512], w16[768], hash[16], v2[16], proof[16];
    uint8_t blob[1200] = { 0 }, zero[24] = { 0 }, chal[8];
    const uint8_t *in, *info;
    char domain[128] = "";
    const char *slash = strpbrk(user, "\\/");
    size_t end = 64, i, infolen, bloblen;
    int ulen, dlen, plen, err;
    uint64_t now = 0;
    struct timeval t;

    if (slash && (size_t)(slash - user) < sizeof domain) {
        memcpy(domain, user, (size_t)(slash - user));
        domain[slash - user] = 0;
        user = slash + 1;
    }
    if (!*user) { user = "guest"; }
    ulen = to16(user, u16, sizeof u16);
    dlen = to16(domain, d16, sizeof d16);
    plen = to16(pass, w16, sizeof w16);
    if (ulen < 0 || dlen < 0 || plen < 0) { return SMB_EAUTH; }

    err = challenge(s, &in, &info, &infolen);
    if (err) { return err; }
    if (infolen > sizeof blob - 48) { return SMB_EOTHER; }
    memcpy(chal, in + 24, 8);

    /* час беремо в NAS: годинник телевізора може відставати */
    for (i = 0; i + 4 <= infolen && g16(info + i); i += 4 + g16(info + i + 2)) {
        if (g16(info + i) == 7 && g16(info + i + 2) == 8 && i + 12 <= infolen) { now = g64(info + i + 4); }
    }
    if (!now) {
        gettimeofday(&t, 0);
        now = ((uint64_t)t.tv_sec + 11644473600ULL) * 10000000ULL + (uint64_t)t.tv_usec * 10;
    }

    md4(w16, (size_t)plen, hash);
    memcpy(up, u16, (size_t)ulen);
    upper16(up, ulen);
    hmac_md5(hash, 16, up, (size_t)ulen, d16, (size_t)dlen, v2);
    blob[16] = blob[17] = 1;
    p64(blob + 24, now);
    random_bytes(blob + 32, 8);
    memcpy(blob + 44, info, infolen);
    bloblen = 28 + infolen + 4;
    hmac_md5(v2, 16, chal, 8, blob + 16, bloblen, proof);
    memcpy(blob, proof, 16);
    hmac_md5(v2, 16, proof, 16, 0, 0, s->key);

    memcpy(msg, "NTLMSSP", 8);
    p32(msg + 8, 3);
    field(msg, 28, &end, d16, (size_t)dlen);
    field(msg, 36, &end, u16, (size_t)ulen);
    field(msg, 44, &end, u16, 0);
    field(msg, 12, &end, zero, 24);
    field(msg, 20, &end, blob, 16 + bloblen);
    field(msg, 52, &end, zero, 0);
    p32(msg + 60, FLAGS);
    err = session_setup(s, msg, end, 0);
    if (err) { return err; }
    if (s->status) { return s->status == 0xC0000022u ? SMB_EAUTH : explain(s->status); }
    s->guest = (g16(s->rx + HDR + 2) & 3) != 0;
    s->sign = s->must_sign && !s->guest; /* ключ є лише тепер; без вимоги NAS не підписуємо */
    /* Samba може мовчки пустити незнайомий логін гостем: для людини це «логін не підійшов» */
    return s->guest && *pass ? SMB_EAUTH : SMB_OK;
}

int smb_connect(smb *s, const char *host, int port, const char *user, const char *pass) {
    int err;
    memset(s, 0, sizeof *s);
    s->credits = 1;
    s->wait = WAIT_MS;
    snprintf(s->host, sizeof s->host, "%s", host);
    s->fd = dial(host, port);
    if (s->fd < 0) { return SMB_ENET; }
    err = hello(s);
    if (!err) { err = login(s, user, pass); }
    if (err) { smb_close(s); }
    return err;
}

void smb_close(smb *s) {
    if (s->fd >= 0) { close(s->fd); }
    s->fd = -1;
    free(s->rx);
    s->rx = 0;
    s->rxcap = 0;
}

int smb_probe(int fd, char *name, size_t cap) {
    smb s;
    const uint8_t *in, *info;
    char full[64 * 3 + 1];
    size_t len, i, n;
    int err, id;
    memset(&s, 0, sizeof s);
    s.credits = 1;
    s.wait = PROBE_MS;
    s.fd = fd;
    name[0] = 0;
    err = hello(&s);
    if (!err && !challenge(&s, &in, &info, &len)) {
        for (i = 0; i + 4 <= len && (id = (int)g16(info + i)) != 0; i += 4 + n) {
            n = g16(info + i + 2);
            if (n > len - i - 4) { break; }
            /* 3 — ім'я в мережі, 1 — старе коротке ім'я; беремо перше, якщо воно є */
            if ((id != 3 && (id != 1 || name[0])) || n < 2 || n > 126) { continue; }
            to8(info + i + 4, n / 2, full);
            full[strcspn(full, ".")] = 0;
            if (full[0] && strcasecmp(full, "localhost")) { snprintf(name, cap, "%s", full); }
        }
    }
    smb_close(&s);
    return err;
}

/* ---------- Папки й файли ---------- */

static int tree(smb *s, const char *share) {
    uint8_t pkt[4 + HDR + 8 + 1200] = { 0 }, *b = pkt + 4 + HDR;
    char path[600];
    int n, err;
    if (s->share[0] && !strcmp(s->share, share)) { return SMB_OK; }
    if (strlen(share) >= sizeof s->share) { return SMB_ESHARE; }
    snprintf(path, sizeof path, "\\\\%s\\%s", s->host, share);
    n = to16(path, b + 8, 1200);
    if (n < 0) { return SMB_ESHARE; }
    p16(b, 9);
    p16(b + 4, HDR + 8);
    p16(b + 6, (uint32_t)n);
    s->share[0] = 0;
    err = ask(s, TREE_CONNECT, pkt, 8 + (size_t)n);
    if (err) { return err == SMB_ENOENT ? SMB_ESHARE : err; }
    s->tid = g32(s->rx + 36);
    snprintf(s->share, sizeof s->share, "%s", share);
    return SMB_OK;
}

enum { OPEN = 1, OPEN_OR_CREATE = 3, START_OVER = 5 };

static int create(smb *s, const char *path, uint32_t access, uint32_t how, smb_file *f) {
    uint8_t pkt[4 + HDR + 56 + 2100] = { 0 }, *b = pkt + 4 + HDR;
    int n = to16(path, b + 56, 2100), i, err;
    if (n < 0) { return SMB_ENOENT; }
    for (i = 0; i < n; i += 2) { if (g16(b + 56 + i) == '/') { p16(b + 56 + i, '\\'); } }
    p16(b, 57);
    p32(b + 4, 2);
    p32(b + 24, access);
    p32(b + 32, 7); /* іншим не заважаємо читати, писати й видаляти */
    p32(b + 36, how);
    p16(b + 44, HDR + 56);
    p16(b + 46, (uint32_t)n);
    err = ask(s, CREATE, pkt, 56 + (size_t)(n ? n : 1));
    if (err) { return err; }
    if (!fits(s, HDR, 80)) { return SMB_EOTHER; }
    b = s->rx + HDR;
    f->size = g64(b + 48);
    f->dir = (g32(b + 56) & 0x10) != 0;
    memcpy(f->id, b + 64, 16);
    return SMB_OK;
}

int smb_open(smb *s, const char *share, const char *path, smb_file *f) {
    int err = tree(s, share);
    return err ? err : create(s, path, 0x81, OPEN, f); /* читати дані й атрибути */
}

void smb_done(smb *s, const smb_file *f) {
    uint8_t pkt[4 + HDR + 24] = { 0 }, *b = pkt + 4 + HDR;
    p16(b, 24);
    memcpy(b + 8, f->id, 16);
    call(s, CLOSE, pkt, 24, 1);
}

long smb_read(smb *s, const smb_file *f, uint64_t offset, uint32_t len, const uint8_t **data) {
    uint8_t pkt[4 + HDR + 49] = { 0 }, *b = pkt + 4 + HDR;
    uint32_t pages, off, got;
    int err;
    if (len > s->max_read) { len = s->max_read; }
    pages = (len + 65535) / 65536;
    if (pages > 1 && (s->dialect == 0x0202 || pages > s->credits)) {
        pages = s->dialect == 0x0202 || !s->credits ? 1 : s->credits;
        len = pages * 65536;
    }
    p16(b, 49);
    b[2] = HDR + 16;
    p32(b + 4, len);
    p64(b + 8, offset);
    memcpy(b + 16, f->id, 16);
    err = call(s, READ, pkt, 49, pages);
    if (err) { return err; }
    if (s->status == ST_END_OF_FILE) { return 0; }
    if (s->status && s->status != ST_BUFFER_OVERFLOW) { return explain(s->status); }
    if (!fits(s, HDR, 16)) { return SMB_EOTHER; }
    off = s->rx[HDR + 2];
    got = g32(s->rx + HDR + 4);
    if (got > len || !fits(s, off, got)) { return SMB_EOTHER; }
    *data = s->rx + off;
    return (long)got;
}

int smb_list(smb *s, const char *share, const char *path, smb_entry each, void *arg) {
    uint8_t pkt[4 + HDR + 34], *b = pkt + 4 + HDR, *e;
    char *name = malloc(65536 / 2 * 3 + 1);
    smb_file d;
    uint32_t off, len, at, next, nlen;
    uint64_t when;
    int err = name ? tree(s, share) : SMB_EOTHER, first = 1;
    if (!err) { err = create(s, path, 0x81, OPEN, &d); }
    if (err) { free(name); return err; }
    if (!d.dir) { smb_done(s, &d); free(name); return SMB_ENOENT; }
    for (;; first = 0) {
        memset(pkt, 0, sizeof pkt);
        p16(b, 33);
        b[2] = 1; /* ім'я, розмір, дати */
        b[3] = first ? 1 : 0;
        memcpy(b + 8, d.id, 16);
        p16(b + 24, HDR + 32);
        p16(b + 26, 2);
        p32(b + 28, 65536);
        b[32] = '*';
        err = call(s, QUERY_DIRECTORY, pkt, 34, 1);
        if (err) { break; }
        if (s->status == ST_NO_MORE_FILES) { break; }
        /* порожня папка: деякі сервери відповідають «немає такого файлу» */
        if (s->status) { err = first && s->status == 0xC000000Fu ? SMB_OK : explain(s->status); break; }
        off = g16(s->rx + HDR + 2);
        len = g32(s->rx + HDR + 4);
        if (!len) { break; }
        if (!fits(s, off, len)) { err = SMB_EOTHER; break; }
        for (at = 0; at + 64 <= len; at += next) {
            e = s->rx + off + at;
            next = g32(e);
            nlen = g32(e + 60);
            if (nlen > len - at - 64) { err = SMB_EOTHER; break; }
            to8(e + 64, nlen / 2, name);
            if (strcmp(name, ".") && strcmp(name, "..")) {
                when = g64(e + 24) / 10000;
                each(arg, name, (g32(e + 56) & 0x10) != 0, g64(e + 40), when > 11644473600000ULL ? when - 11644473600000ULL : 0);
            }
            if (!next) { break; }
        }
        if (err) { break; }
    }
    if (err != SMB_ENET) { smb_done(s, &d); }
    free(name);
    return err;
}

/* ---------- Спільні папки: NetrShareEnum через канал srvsvc ---------- */

static int put(smb *s, const smb_file *f, uint64_t at, const uint8_t *data, size_t len) {
    uint8_t *pkt = len <= 65536 ? calloc(1, 4 + HDR + 48 + len) : 0, *b;
    int err;
    if (!pkt) { return SMB_EOTHER; }
    b = pkt + 4 + HDR;
    p16(b, 49);
    p16(b + 2, HDR + 48);
    p32(b + 4, (uint32_t)len);
    memcpy(b + 16, f->id, 16);
    memcpy(b + 48, data, len);
    p64(b + 8, at);
    err = ask(s, WRITE, pkt, 48 + len);
    free(pkt);
    return err;
}

/* Новіша половина журналу, з початку рядка. Байти в *out звільняє той, хто викликав. */
static int newer_half(smb *s, const smb_file *f, uint32_t want, uint8_t **out, size_t *len) {
    const uint8_t *data;
    uint8_t *p, *line;
    uint32_t have = 0;
    long n;
    if (want > f->size) { want = (uint32_t)f->size; }
    p = malloc(want + 1);
    if (!p) { return SMB_EOTHER; }
    while (have < want) {
        n = smb_read(s, f, f->size - want + have, want - have, &data);
        if (n <= 0) { free(p); return n ? (int)n : SMB_EOTHER; }
        memcpy(p + have, data, (size_t)n);
        have += (uint32_t)n;
    }
    line = memchr(p, '\n', have);
    *len = line ? have - (size_t)(line + 1 - p) : 0;
    if (line) { memmove(p, line + 1, *len); }
    *out = p;
    return SMB_OK;
}

int smb_append(smb *s, const char *share, const char *path, const void *data, size_t len, uint32_t max) {
    smb_file f;
    uint8_t *kept = 0;
    size_t left = 0, at, n;
    int err = tree(s, share);
    if (!err) { err = create(s, path, 0x87, OPEN_OR_CREATE, &f); } /* читати, писати, дописувати, бачити розмір */
    if (err) { return err; }
    if (f.dir) { smb_done(s, &f); return SMB_EDENIED; }
    if (f.size + len > max) {
        err = newer_half(s, &f, max / 2, &kept, &left);
        smb_done(s, &f);
        if (!err) { err = create(s, path, 0x87, START_OVER, &f); }
        if (err) { free(kept); return err; }
        for (at = 0; at < left && !err; at += n) {
            n = left - at < 65536 ? left - at : 65536;
            err = put(s, &f, at, kept + at, n);
        }
        free(kept);
        f.size = left;
    }
    if (!err) { err = put(s, &f, f.size, data, len); }
    smb_done(s, &f);
    return err;
}

/* Одна відповідь RPC, складена з фрагментів: лише корисна частина, без заголовків по 24 байти. */
static int pipe_reply(smb *s, const smb_file *f, uint8_t **out, size_t *outlen) {
    uint8_t *raw = 0, *more;
    const uint8_t *data;
    size_t have = 0, at = 0, frag, n = 0;
    long got;
    int last = 0;
    while (!last) {
        while (have - at < 24 || have - at < g16(raw + at + 8)) {
            got = smb_read(s, f, 0, 4280, &data);
            if (got <= 0 || have > 1 << 20) { free(raw); return got < 0 ? (int)got : SMB_EOTHER; }
            more = realloc(raw, have + (size_t)got);
            if (!more) { free(raw); return SMB_EOTHER; }
            raw = more;
            memcpy(raw + have, data, (size_t)got);
            have += (size_t)got;
        }
        frag = g16(raw + at + 8);
        if (frag < 24 || raw[at] != 5 || (raw[at + 2] != 2 && raw[at + 2] != 12)) { free(raw); return SMB_EDENIED; }
        last = raw[at + 3] & 2;
        memmove(raw + n, raw + at + 24, frag - 24);
        n += frag - 24;
        at += frag;
    }
    *out = raw;
    *outlen = n;
    return SMB_OK;
}

static uint32_t ndr32(const uint8_t *p, size_t len, size_t *at) {
    uint32_t v = *at + 4 <= len ? g32(p + *at) : 0;
    *at += 4;
    return v;
}

static int ndr_string(const uint8_t *p, size_t len, size_t *at, char *out, size_t cap) {
    uint32_t units;
    ndr32(p, len, at);
    ndr32(p, len, at);
    units = ndr32(p, len, at);
    if (*at > len || units > (len - *at) / 2) { return 0; }
    if (out && (size_t)units * 3 + 1 <= cap) { to8(p + *at, units, out); }
    *at += ((size_t)units * 2 + 3) & ~(size_t)3;
    return 1;
}

int smb_shares(smb *s, void (*each)(void *arg, const char *name), void *arg) {
    static const uint8_t bind[72] = {
        5, 0, 11, 3, 16, 0, 0, 0, 72, 0, 0, 0, 1, 0, 0, 0, 0xb8, 0x10, 0xb8, 0x10, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0,
        0xc8, 0x4f, 0x32, 0x4b, 0x70, 0x16, 0xd3, 0x01, 0x12, 0x78, 0x5a, 0x47, 0xbf, 0x6e, 0xe1, 0x88, 3, 0, 0, 0,
        0x04, 0x5d, 0x88, 0x8a, 0xeb, 0x1c, 0xc9, 0x11, 0x9f, 0xe8, 0x08, 0x00, 0x2b, 0x10, 0x48, 0x60, 2, 0, 0, 0 };
    uint8_t req[512] = { 5, 0, 0, 3, 16 }, *r = 0, *kinds = 0;
    char server[260], name[1024];
    size_t len = 0, at, i;
    uint32_t count, units;
    smb_file f;
    int n, err = tree(s, "IPC$");
    if (!err) { err = create(s, "srvsvc", 0x0012019F, OPEN, &f); }
    if (err) { return err; }
    err = put(s, &f, 0, bind, sizeof bind);
    if (!err) { err = pipe_reply(s, &f, &r, &len); }
    free(r);
    r = 0;
    if (!err) {
        snprintf(server, sizeof server, "\\\\%.120s", s->host);
        n = to16(server, req + 40, 300); /* рядок стоїть після вказівника й трьох довжин */
        if (n < 0) { n = 0; }
        units = (uint32_t)n / 2 + 1;
        p32(req + 12, 2);
        p16(req + 22, 15);
        p32(req + 24, 0x20000);
        p32(req + 28, units);
        p32(req + 36, units);
        at = 40 + (((size_t)units * 2 + 3) & ~(size_t)3);
        p32(req + at, 1);
        p32(req + at + 4, 1);
        p32(req + at + 8, 0x20004);
        p32(req + at + 12, 0);
        p32(req + at + 16, 0);
        p32(req + at + 20, 0xFFFFFFFFu);
        p32(req + at + 24, 0);
        at += 28;
        p16(req + 8, (uint32_t)at);
        p32(req + 16, (uint32_t)at - 24);
        err = put(s, &f, 0, req, at);
    }
    if (!err) { err = pipe_reply(s, &f, &r, &len); }
    if (!err) {
        at = 12;
        count = ndr32(r, len, &at);
        at += 8;
        kinds = count <= len / 12 ? malloc(count + 1) : 0;
        if (!kinds) { err = SMB_EOTHER; }
        else {
            for (i = 0; i < count; i++) {
                ndr32(r, len, &at);
                units = ndr32(r, len, &at);
                kinds[i] = (uint8_t)((units == 0 ? 1 : 0) | (ndr32(r, len, &at) ? 2 : 0)); /* 1: диск, 2: є опис */
            }
            for (i = 0; i < count && at <= len; i++) {
                name[0] = 0;
                if (!ndr_string(r, len, &at, name, sizeof name)) { break; }
                if ((kinds[i] & 2) && !ndr_string(r, len, &at, 0, 0)) { break; }
                if ((kinds[i] & 1) && name[0] && name[strlen(name) - 1] != '$') { each(arg, name); }
            }
        }
    }
    free(kinds);
    free(r);
    if (err != SMB_ENET) { smb_done(s, &f); }
    return err;
}
