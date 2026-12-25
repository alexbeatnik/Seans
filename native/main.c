/*
 * Міст між апкою й NAS: читає мережевий диск по SMB і віддає його апці та плеєру телевізора по HTTP.
 * Пише на диск лише журнал, і назва його файлу задана тут, тож відео ніхто не зіпсує.
 * Слухає лише 127.0.0.1, тобто сам телевізор, і відповідає лише тому, хто знає ключ з адреси.
 *
 *   POST /<ключ>/nas            id, host, user, pass, check=1   → {"shares":["Video",…]}
 *   GET  /<ключ>/list/<id>/<спільна папка>/<шлях>               → {"items":[{"name","dir","size","time"}]}
 *   GET  /<ключ>/scan/<IP телевізора>/<від>-<до>              → {"nas":[{"host","name"}]}, диски в цій мережі
 *   GET  /<ключ>/file/<id>/<спільна папка>/<шлях>               → файл, з Range
 *   POST /<ключ>/log/<id>/<спільна папка>/<шлях>                → дописує текст у seans.log у цій папці
 *
 * На телевізорі це модуль Native Client, на комп'ютері для перевірки звичайна програма: код той самий.
 */
#if defined(__native_client__) && !defined(TV)
#define TV 1
#endif

#include "avi.h"
#include "smb.h"
#include <arpa/inet.h>
#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

#define PORT 8977
#define MAX_NAS 8
#define MAX_THREADS 32
#define IDLE_MAX 4
#define IDLE_SEC 60
#define CHUNK (512 * 1024)
#define PATIENCE_MS 60000 /* стільки чекаємо на NAS, коли відео вже грає */
#define INDEX_PAUSE_MS 100
#define SCAN_ONCE 32   /* на телевізорі кожен сокет займає мегабайт */
#define SCAN_MS 800
#define LOG_NAME "seans.log"
#define LOG_MAX (1024 * 1024)

typedef struct { char id[16], host[128], user[128], pass[128]; int port, gen; } nas_t;
typedef struct { smb s; char id[16]; int gen, pooled; time_t at; } conn;

static char token[64];
static nas_t nases[MAX_NAS];
static conn *idle[IDLE_MAX];
static int threads, gens;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;

/* ---------- З'єднання з NAS ---------- */

static int find(const char *id, nas_t *out) {
    int i, ok = 0;
    pthread_mutex_lock(&lock);
    for (i = 0; i < MAX_NAS; i++) { if (nases[i].id[0] && !strcmp(nases[i].id, id)) { *out = nases[i]; ok = 1; } }
    pthread_mutex_unlock(&lock);
    return ok;
}

static int remember(const nas_t *n) {
    int i, at = -1;
    pthread_mutex_lock(&lock);
    for (i = MAX_NAS - 1; i >= 0; i--) { if (!nases[i].id[0]) { at = i; } }
    for (i = 0; i < MAX_NAS; i++) { if (!strcmp(nases[i].id, n->id)) { at = i; } }
    if (at >= 0) { nases[at] = *n; nases[at].gen = ++gens; }
    pthread_mutex_unlock(&lock);
    return at >= 0;
}

/* ---------- Журнал ---------- */

static long long now_ms(void) {
    struct timeval t;
    gettimeofday(&t, 0);
    return (long long)t.tv_sec * 1000 + t.tv_usec / 1000;
}

static struct { long long at; char text[160]; } notes[24];
static int noted;

/* Що сталося в модулі. Рядки чекають тут, доки апка пришле свої. */
static void note(const char *fmt, ...) {
    va_list a;
    pthread_mutex_lock(&lock);
    if (noted < (int)(sizeof notes / sizeof *notes)) {
        notes[noted].at = now_ms();
        va_start(a, fmt);
        vsnprintf(notes[noted++].text, sizeof notes->text, fmt, a);
        va_end(a);
    }
    pthread_mutex_unlock(&lock);
}

static void drop(conn *c) {
    if (c) { smb_close(&c->s); free(c); }
}

/* Вільне з'єднання з запасу або нове. */
static int borrow(const char *id, int fresh, conn **out) {
    conn *c = 0, *old[IDLE_MAX];
    nas_t n;
    int i, err, k = 0;
    if (!find(id, &n)) { return SMB_ENOENT; }
    pthread_mutex_lock(&lock);
    for (i = 0; i < IDLE_MAX; i++) {
        if (!idle[i]) { continue; }
        if (time(0) - idle[i]->at > IDLE_SEC || (!strcmp(idle[i]->id, id) && (fresh || idle[i]->gen != n.gen))) { old[k++] = idle[i]; idle[i] = 0; }
        else if (!c && !strcmp(idle[i]->id, id)) { c = idle[i]; idle[i] = 0; }
    }
    pthread_mutex_unlock(&lock);
    while (k) { drop(old[--k]); }
    if (c) { c->pooled = 1; *out = c; return SMB_OK; }
    c = calloc(1, sizeof *c);
    if (!c) { return SMB_EOTHER; }
    err = smb_connect(&c->s, n.host, n.port, n.user, n.pass);
    if (err) { free(c); return err; }
    snprintf(c->id, sizeof c->id, "%s", id);
    c->gen = n.gen;
    *out = c;
    return SMB_OK;
}

static void give(conn *c) {
    int i;
    c->at = time(0);
    pthread_mutex_lock(&lock);
    for (i = 0; i < IDLE_MAX && c; i++) { if (!idle[i]) { idle[i] = c; c = 0; } }
    pthread_mutex_unlock(&lock);
    drop(c);
}

/* ---------- Текст відповіді ---------- */

typedef struct { char *p; size_t len, cap; int items, bad; } text;

static void put(text *t, const char *s, size_t n) {
    char *more;
    size_t cap;
    if (t->len + n + 1 > t->cap) {
        cap = (t->cap + n + 256) * 2;
        more = realloc(t->p, cap);
        if (!more) { t->bad = 1; return; }
        t->p = more;
        t->cap = cap;
    }
    memcpy(t->p + t->len, s, n);
    t->len += n;
    t->p[t->len] = 0;
}

static void puts_(text *t, const char *s) { put(t, s, strlen(s)); }

static void quoted(text *t, const char *s) {
    char esc[8];
    puts_(t, "\"");
    for (; *s; s++) {
        if (*s == '"' || *s == '\\') { esc[0] = '\\'; esc[1] = *s; put(t, esc, 2); }
        else if ((unsigned char)*s < 32) { snprintf(esc, sizeof esc, "\\u%04x", (unsigned char)*s); puts_(t, esc); }
        else { put(t, s, 1); }
    }
    puts_(t, "\"");
}

static void on_share(void *arg, const char *name) {
    text *t = arg;
    if (t->items++) { puts_(t, ","); }
    quoted(t, name);
}

static void on_entry(void *arg, const char *name, int dir, uint64_t size, uint64_t mtime) {
    text *t = arg;
    char tail[96];
    if (t->items++) { puts_(t, ","); }
    puts_(t, "{\"name\":");
    quoted(t, name);
    snprintf(tail, sizeof tail, ",\"dir\":%s,\"size\":%llu,\"time\":%llu}", dir ? "true" : "false", (unsigned long long)size, (unsigned long long)mtime);
    puts_(t, tail);
}

/* ---------- HTTP ---------- */

static int out(int fd, const void *data, size_t len) {
    const char *p = data;
    ssize_t n;
    while (len) {
        n = send(fd, p, len, 0);
        if (n < 0 && errno == EINTR) { continue; }
        if (n <= 0) { return 0; }
        p += n;
        len -= (size_t)n;
    }
    return 1;
}

static void reply(int fd, int code, const char *body) {
    char head[256];
    snprintf(head, sizeof head, "HTTP/1.1 %d %s\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: %lu\r\n"
        "Access-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n", code, code == 200 ? "OK" : "Error", (unsigned long)strlen(body));
    if (out(fd, head, strlen(head))) { out(fd, body, strlen(body)); }
}

static void reply_error(int fd, int err) {
    static const struct { int err, code; const char *name; } MAP[] = {
        { SMB_ENET, 502, "network" }, { SMB_EAUTH, 403, "auth" }, { SMB_EDENIED, 403, "denied" },
        { SMB_ENOENT, 404, "notfound" }, { SMB_ESHARE, 404, "share" }, { SMB_EOTHER, 500, "other" } };
    char body[64];
    size_t i;
    for (i = 0; i < sizeof MAP / sizeof *MAP - 1 && MAP[i].err != err; i++) { }
    snprintf(body, sizeof body, "{\"error\":\"%s\"}", MAP[i].name);
    reply(fd, MAP[i].code, body);
}

static int hex(int c) { return c >= '0' && c <= '9' ? c - '0' : (c | 32) >= 'a' && (c | 32) <= 'f' ? (c | 32) - 'a' + 10 : -1; }

static void unescape(char *s, int form) {
    char *o = s;
    for (; *s; s++) {
        if (*s == '%' && hex(s[1]) >= 0 && hex(s[2]) >= 0 && (hex(s[1]) || hex(s[2]))) { *o++ = (char)(hex(s[1]) << 4 | hex(s[2])); s += 2; }
        else { *o++ = form && *s == '+' ? ' ' : *s; }
    }
    *o = 0;
}

/* Значення поля з тіла форми. */
static void form(const char *body, const char *name, char *dst, size_t cap) {
    size_t n = strlen(name), len;
    const char *p = body, *e;
    char *tmp;
    dst[0] = 0;
    while (p && *p) {
        e = strchr(p, '&');
        if (!strncmp(p, name, n) && p[n] == '=') {
            p += n + 1;
            len = e ? (size_t)(e - p) : strlen(p);
            tmp = malloc(len + 1);
            if (!tmp) { return; }
            memcpy(tmp, p, len);
            tmp[len] = 0;
            unescape(tmp, 1);
            snprintf(dst, cap, "%s", tmp);
            free(tmp);
            return;
        }
        p = e ? e + 1 : 0;
    }
}

static void do_nas(int fd, const char *body) {
    nas_t n;
    char check[4], *colon;
    text t = { 0 };
    conn *c = 0;
    int err;
    memset(&n, 0, sizeof n);
    form(body, "id", n.id, sizeof n.id);
    form(body, "host", n.host, sizeof n.host);
    form(body, "user", n.user, sizeof n.user);
    form(body, "pass", n.pass, sizeof n.pass);
    form(body, "check", check, sizeof check);
    n.port = 445;
    colon = strrchr(n.host, ':');
    if (colon) { *colon = 0; n.port = atoi(colon + 1); }
    if (!n.id[0] || !n.host[0] || n.port < 1 || n.port > 65535 || !remember(&n)) { reply_error(fd, SMB_EOTHER); return; }
    if (check[0] != '1') { reply(fd, 200, "{}"); return; }
    err = borrow(n.id, 1, &c);
    if (err) { reply_error(fd, err); return; }
    puts_(&t, "{\"shares\":[");
    err = smb_shares(&c->s, on_share, &t);
    puts_(&t, "]}");
    if (err == SMB_ENET) { drop(c); reply_error(fd, err); }
    else if (t.bad) { give(c); reply_error(fd, SMB_EOTHER); }
    else { give(c); reply(fd, 200, t.p); } /* увійшли, але переліку не показують: список порожній */
    free(t.p);
}

/* ---------- Пошук дисків ---------- */

static int home_net(uint32_t a) {
    return a >> 24 == 10 || a >> 24 == 127 || a >> 20 == 0xAC1 || a >> 16 == 0xC0A8 || a >> 16 == 0xA9FE;
}

/* Починає з'єднання, не чекаючи на нього; -1 — туди не дістатися. */
static int knock(uint32_t ip, int port) {
    struct sockaddr_in a;
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) { return -1; }
    memset(&a, 0, sizeof a);
    a.sin_family = AF_INET;
    a.sin_port = htons((uint16_t)port);
    a.sin_addr.s_addr = htonl(ip);
    if (!fcntl(fd, F_SETFL, O_NONBLOCK) && (!connect(fd, (struct sockaddr *)&a, sizeof a) || errno == EINPROGRESS)) { return fd; }
    close(fd);
    return -1;
}

/* <IP>[:порт]/<від>-<до>: стукаємо в сусідні адреси й розпитуємо тих, хто відчинив. */
static void do_scan(int fd, char *p) {
    struct pollfd pf[SCAN_ONCE];
    struct { int ip; long long until; } at[SCAN_ONCE];
    struct { int ip, fd; } hit[SCAN_ONCE];
    struct in_addr own;
    char *range = strchr(p, '/'), *colon, name[64], item[64];
    int port = 445, from = 0, to = 0, n = 0, hits = 0, i, bad;
    uint32_t me;
    long long t, wait;
    socklen_t len;
    text out_ = { 0 };
    if (range) { *range++ = 0; if (sscanf(range, "%d-%d", &from, &to) != 2) { from = 0; } }
    colon = strchr(p, ':');
    if (colon) { *colon = 0; port = atoi(colon + 1); }
    if (inet_pton(AF_INET, p, &own) != 1 || !home_net(me = ntohl(own.s_addr)) || from < 1 || to > 254 || port < 1 || port > 65535) { reply_error(fd, SMB_EOTHER); return; }
    while (from <= to || n) {
        while (from <= to && n < SCAN_ONCE) {
            uint32_t ip = (me & 0xFFFFFF00u) | (uint32_t)from++;
            if (ip == me) { continue; }
            pf[n].fd = knock(ip, port);
            if (pf[n].fd < 0) { continue; }
            pf[n].events = POLLOUT;
            at[n].ip = (int)(ip & 255);
            at[n++].until = now_ms() + SCAN_MS;
        }
        if (!n) { break; }
        wait = at[0].until - now_ms(); /* найстаріше завжди перше */
        for (i = 0; i < n; i++) { pf[i].revents = 0; }
        if (poll(pf, (nfds_t)n, wait > 0 ? (int)wait : 0) < 0 && errno != EINTR) { for (i = 0; i < n; i++) { pf[i].revents = 0; at[i].until = 0; } }
        t = now_ms();
        for (i = 0; i < n; ) {
            if (!pf[i].revents && t < at[i].until) { i++; continue; }
            bad = 1;
            len = sizeof bad;
            if (pf[i].revents && getsockopt(pf[i].fd, SOL_SOCKET, SO_ERROR, &bad, &len)) { bad = 1; }
            if (!bad && hits < SCAN_ONCE) { hit[hits].ip = at[i].ip; hit[hits++].fd = pf[i].fd; }
            else { close(pf[i].fd); }
            n--;
            memmove(pf + i, pf + i + 1, (size_t)(n - i) * sizeof *pf);
            memmove(at + i, at + i + 1, (size_t)(n - i) * sizeof *at);
        }
    }
    puts_(&out_, "{\"nas\":[");
    for (i = 0; i < hits; i++) {
        fcntl(hit[i].fd, F_SETFL, 0);
        if (smb_probe(hit[i].fd, name, sizeof name)) { continue; }
        snprintf(item, sizeof item, "%s{\"host\":\"%u.%u.%u.%d", out_.items++ ? "," : "", (unsigned)(me >> 24), (unsigned)(me >> 16 & 255), (unsigned)(me >> 8 & 255), hit[i].ip);
        puts_(&out_, item);
        if (port != 445) { snprintf(item, sizeof item, ":%d", port); puts_(&out_, item); }
        puts_(&out_, "\",\"name\":");
        quoted(&out_, name);
        puts_(&out_, "}");
    }
    puts_(&out_, "]}");
    if (out_.bad) { reply_error(fd, SMB_EOTHER); } else { reply(fd, 200, out_.p); }
    free(out_.p);
}

/* id/спільна папка/шлях: ділимо до розкодування, щоб %2F не змінив поділу */
static int split(char *p, char **id, char **share, char **path) {
    static char none[1] = "";
    size_t n;
    *id = p;
    p = strchr(p, '/');
    if (!p) { return 0; }
    *p++ = 0;
    *share = p;
    p = strchr(p, '/');
    if (p) { *p++ = 0; *path = p; unescape(p, 0); } else { *path = none; }
    unescape(*id, 0);
    unescape(*share, 0);
    n = strlen(*path);
    if (n && (*path)[n - 1] == '/') { (*path)[n - 1] = 0; }
    return **share != 0;
}

static void do_list(int fd, char *rest) {
    char *id, *share, *path;
    conn *c = 0;
    text t = { 0 };
    int err, again;
    if (!split(rest, &id, &share, &path)) { reply_error(fd, SMB_ENOENT); return; }
    for (again = 0; ; again = 1) {
        err = borrow(id, again, &c);
        if (err) { break; }
        t.len = 0;
        t.items = 0;
        puts_(&t, "{\"items\":[");
        err = smb_list(&c->s, share, path, on_entry, &t);
        if (err != SMB_ENET) { give(c); break; }
        /* з'єднання із запасу могло вмерти, поки лежало: пробуємо ще раз новим */
        again = again || !c->pooled;
        drop(c);
        if (again) { break; }
    }
    puts_(&t, "]}");
    if (err) { reply_error(fd, err); } else if (t.bad) { reply_error(fd, SMB_EOTHER); } else { reply(fd, 200, t.p); }
    free(t.p);
}

static int open_file(const char *id, const char *share, const char *path, int fresh, conn **c, smb_file *f) {
    int err;
    for (;; fresh = 1) {
        err = borrow(id, fresh, c);
        if (err) { *c = 0; return err; }
        err = smb_open(&(*c)->s, share, path, f);
        if (!err && f->dir) { smb_done(&(*c)->s, f); err = SMB_ENOENT; }
        if (!err) { return SMB_OK; }
        if (err != SMB_ENET) { give(*c); *c = 0; return err; }
        fresh = fresh || !(*c)->pooled;
        drop(*c);
        *c = 0;
        if (fresh) { return err; }
    }
}

/* Запит уже прочитано, тож будь-яка подія на цьому сокеті означає, що плеєр пішов. Чекає не довше за ms. */
static int gone(int fd, int ms) {
    struct pollfd p;
    p.fd = fd;
    p.events = POLLIN;
    p.revents = 0;
    return poll(&p, 1, ms) > 0;
}

static const char *kind(const char *path) {
    static const char *const T[][2] = { { ".mp4", "video/mp4" }, { ".m4v", "video/mp4" }, { ".mov", "video/quicktime" }, { ".mkv", "video/x-matroska" },
        { ".avi", "video/x-msvideo" }, { ".ts", "video/mp2t" }, { ".m2ts", "video/mp2t" }, { ".mpg", "video/mpeg" }, { ".wmv", "video/x-ms-wmv" }, { ".webm", "video/webm" } };
    const char *dot = strrchr(path, '.');
    size_t i;
    for (i = 0; dot && i < sizeof T / sizeof *T; i++) { if (!strcasecmp(dot, T[i][0])) { return T[i][1]; } }
    return "application/octet-stream";
}

/* Останнє відкрите відео. Великий AVI плеєр бачить з іншим покажчиком (див. avi.h), і складати його щоразу довго. */
typedef struct { avi_view v; char *key; uint64_t size; int flat, refs; } view_t;
static view_t *view_now;
static pthread_mutex_t building = PTHREAD_MUTEX_INITIALIZER;
typedef struct { smb *s; smb_file *f; } source;

static long read_source(void *arg, uint64_t at, uint32_t len, const uint8_t **data) {
    source *x = arg;
    return smb_read(x->s, x->f, at, len > CHUNK ? CHUNK : len, data);
}

static void view_drop(view_t *w) {
    int left;
    if (!w) { return; }
    pthread_mutex_lock(&lock);
    left = --w->refs;
    pthread_mutex_unlock(&lock);
    if (!left) { avi_free(&w->v); free(w->key); free(w); }
}

static view_t *view_swap(view_t *w) {
    view_t *old;
    pthread_mutex_lock(&lock);
    old = view_now;
    view_now = w;
    pthread_mutex_unlock(&lock);
    return old;
}

/* Яким плеєр має побачити цей файл; 0 — таким, як є. Кожен виклик потребує view_drop. */
static view_t *view_hold(conn *c, smb_file *f, const char *id, const char *share, const char *path) {
    size_t len = strlen(id) + strlen(share) + strlen(path) + 3;
    const char *type = kind(path);
    long long began = now_ms();
    source from;
    view_t *w;
    char *key;
    int r;
    if (strncmp(type, "video/", 6)) { return 0; }
    if (strcmp(type, "video/x-msvideo")) { view_drop(view_swap(0)); return 0; }
    key = malloc(len);
    if (!key) { return 0; }
    snprintf(key, len, "%s/%s/%s", id, share, path);
    pthread_mutex_lock(&building);
    pthread_mutex_lock(&lock);
    w = view_now && view_now->size == f->size && !strcmp(view_now->key, key) ? view_now : 0;
    if (w) { w->refs++; }
    pthread_mutex_unlock(&lock);
    if (!w && (w = calloc(1, sizeof *w))) {
        view_drop(view_swap(0));
        from.s = &c->s;
        from.f = f;
        r = avi_build(&w->v, read_source, &from, f->size);
        w->key = key;
        key = 0;
        w->size = f->size;
        w->flat = r > 0;
        w->refs = 1;
        if (r > 0) { note("покажчик AVI складено з %d шматків за %lld мс", w->v.pieces, now_ms() - began); }
        if (r < 0) { note("покажчик AVI не прочитався за %lld мс, помилка %d", now_ms() - began, r); }
        else { w->refs++; view_swap(w); }
    }
    pthread_mutex_unlock(&building);
    free(key);
    if (w && !w->flat) { view_drop(w); w = 0; }
    return w;
}

static void do_file(int fd, char *rest, const char *range, int head_only) {
    char *id, *share, *path, head[512], part[96] = "", *e;
    conn *c = 0;
    smb_file f;
    view_t *w;
    uint64_t from = 0, to, size, real, end, ram;
    uint32_t step = 65536;
    const uint8_t *data = 0;
    long n = 1;
    long long until = now_ms() + PATIENCE_MS, began;
    int err, partial = 0, midway = range && !strncasecmp(range, "bytes=", 6) && strcmp(range, "bytes=0-");
    if (!split(rest, &id, &share, &path)) { reply_error(fd, SMB_ENOENT); return; }
    /* плеєр телевізора кожні кілька секунд просить новий шматок: через одну відмову відео б зупинилося */
    began = now_ms();
    do { err = open_file(id, share, path, 0, &c, &f); }
    while ((err == SMB_ENET || err == SMB_EOTHER) && midway && now_ms() < until && !gone(fd, 500));
    if (err) { note("запит %.40s: файл не відкрився за %lld мс, помилка %d", range ? range : "", now_ms() - began, err); reply_error(fd, err); return; }
    if (now_ms() - began > 3000) { note("запит %.40s: файл відкрився аж за %lld мс", range ? range : "", now_ms() - began); }
    real = f.size;
    w = view_hold(c, &f, id, share, path);
    size = w ? w->v.size : real;
    to = size;
    if (range && !strncasecmp(range, "bytes=", 6) && size) {
        range += 6;
        if (*range == '-') {
            from = strtoull(range + 1, 0, 10);
            from = from < size ? size - from : 0;
            partial = 1;
        } else if (isdigit((unsigned char)*range)) {
            from = strtoull(range, &e, 10);
            if (*e == '-') {
                partial = 1;
                if (isdigit((unsigned char)e[1])) { to = strtoull(e + 1, 0, 10) + 1; }
                if (to > size) { to = size; }
            } else { from = 0; }
        }
        if (partial && from >= to) {
            snprintf(head, sizeof head, "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */%llu\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", (unsigned long long)size);
            out(fd, head, strlen(head));
            smb_done(&c->s, &f);
            give(c);
            view_drop(w);
            return;
        }
        if (partial) { snprintf(part, sizeof part, "Content-Range: bytes %llu-%llu/%llu\r\n", (unsigned long long)from, (unsigned long long)to - 1, (unsigned long long)size); }
    }
    snprintf(head, sizeof head, "HTTP/1.1 %s\r\nContent-Type: %s\r\nContent-Length: %llu\r\n%sAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n",
        partial ? "206 Partial Content" : "200 OK", kind(path), (unsigned long long)(to - from), part);
    if (!out(fd, head, strlen(head)) || head_only) { from = to; }
    until = 0;
    while (from < to) {
        data = w ? avi_ram(&w->v, from, &ram) : 0;
        if (data) {
            if (ram > to - from) { ram = to - from; }
            /*
             * Покажчик, який приходить миттєво, плеєр здебільшого губить і відкриває фільм без перемотки. Коли після
             * початку є пауза, як під час читання з диска, вдалих спроб удвічі більше.
             */
            end = from == w->v.tail && ram > step ? step : ram;
            if (!out(fd, data, (size_t)end) || (end < ram && gone(fd, INDEX_PAUSE_MS))) { break; }
            from += end;
            continue;
        }
        end = w && to > w->v.tail ? w->v.tail : to;
        n = c ? smb_read(&c->s, &f, from, end - from < step ? (uint32_t)(end - from) : step, &data) : SMB_ENET;
        if (n > 0) {
            if (w) { avi_patch(&w->v, from, (uint8_t *)data, (size_t)n); }
            if (until) { note("читання з %llu пішло далі за %lld мс", (unsigned long long)from, now_ms() - began); }
            if (!out(fd, data, (size_t)n)) { break; }
            until = 0;
            from += (uint64_t)n;
            if (step < CHUNK) { step *= 2; } /* спершу потроху: плеєр часто бере лише початок і йде далі */
            continue;
        }
        /*
         * NAS заснув, Wi-Fi моргнув чи диск відповів помилкою. Обірвану відповідь плеєр телевізора мовчки вважає
         * кінцем відео, тому відкриваємо файл знову й читаємо з того ж місця, доки є надія.
         */
        if (!until) {
            began = now_ms();
            until = began + PATIENCE_MS;
            note("читання спинилося на %llu: помилка %ld, код %08x", (unsigned long long)from, n, c ? (unsigned)c->s.status : 0);
        } else if (gone(fd, 500) || now_ms() > until) {
            note("читання з %llu не відновилося за %lld мс", (unsigned long long)from, now_ms() - began);
            break;
        }
        drop(c);
        c = 0;
        if (!open_file(id, share, path, 1, &c, &f) && f.size != real) { break; }
    }
    view_drop(w);
    if (n <= 0) { drop(c); return; }
    smb_done(&c->s, &f);
    give(c);
}

static void do_log(int fd, char *rest, const char *body, size_t len) {
    char *id, *share, *path, *file, line[256];
    conn *c = 0;
    text t = { 0 };
    int err, i, sent, again;
    size_t cap;
    if (!split(rest, &id, &share, &path)) { reply_error(fd, SMB_ENOENT); return; }
    cap = strlen(path) + sizeof LOG_NAME + 1;
    file = malloc(cap);
    if (!file) { reply_error(fd, SMB_EOTHER); return; }
    snprintf(file, cap, "%s%s%s", path, *path ? "/" : "", LOG_NAME);
    put(&t, body, len);
    pthread_mutex_lock(&lock);
    sent = noted;
    for (i = 0; i < sent; i++) {
        snprintf(line, sizeof line, "    модуль, %lld с тому: %s\n", (now_ms() - notes[i].at) / 1000, notes[i].text);
        puts_(&t, line);
    }
    pthread_mutex_unlock(&lock);
    for (again = 0; ; again = 1) {
        err = t.bad ? SMB_EOTHER : borrow(id, again, &c);
        if (err) { break; }
        err = smb_append(&c->s, share, file, t.p, t.len, LOG_MAX);
        if (err != SMB_ENET) { give(c); break; }
        drop(c);
        if (again) { break; }
    }
    if (!err) {
        pthread_mutex_lock(&lock);
        noted -= sent;
        memmove(notes, notes + sent, (size_t)noted * sizeof *notes);
        pthread_mutex_unlock(&lock);
    }
    if (err) { reply_error(fd, err); } else { reply(fd, 200, "{}"); }
    free(t.p);
    free(file);
}

static void serve(int fd) {
    enum { CAP = 32768 };
    char *buf = malloc(CAP + 1), *head_end = 0, *line, *next, *target, *p, *range = 0;
    size_t have = 0, body = 0, tl = strlen(token);
    ssize_t n;
    int head_only, post;
    if (!buf) { return; }
    while (have < CAP && !head_end) {
        n = recv(fd, buf + have, CAP - have, 0);
        if (n <= 0) { free(buf); return; }
        have += (size_t)n;
        buf[have] = 0;
        head_end = strstr(buf, "\r\n\r\n");
    }
    if (!head_end) { free(buf); return; }
    *head_end = 0;
    for (line = strstr(buf, "\r\n"); line; line = next) {
        *line = 0;
        line += 2;
        next = strstr(line, "\r\n");
        if (next) { *next = 0; }
        if (!strncasecmp(line, "range:", 6)) { range = line + 6 + strspn(line + 6, " "); }
        if (!strncasecmp(line, "content-length:", 15)) { body = strtoul(line + 15, 0, 10); }
        if (next) { *next = '\r'; }
    }
    if (range) { range[strcspn(range, "\r")] = 0; }
    head_end += 4;
    post = !strncmp(buf, "POST ", 5);
    if (body > (size_t)(buf + CAP - head_end)) { free(buf); return; }
    while (post && (size_t)(buf + have - head_end) < body) {
        n = recv(fd, buf + have, CAP - have, 0);
        if (n <= 0) { free(buf); return; }
        have += (size_t)n;
        buf[have] = 0;
    }
    head_only = !strncmp(buf, "HEAD ", 5);
    target = strchr(buf, ' ');
    target = target ? target + 1 : buf;
    target[strcspn(target, " ?\r")] = 0;
    p = target;
    if (*p != '/' || strncmp(p + 1, token, tl) || p[tl + 1] != '/') { reply(fd, 403, "{\"error\":\"key\"}"); }
    else {
        p += tl + 2;
        if (post && !strcmp(p, "nas")) { do_nas(fd, head_end); }
        else if (post && !strncmp(p, "log/", 4)) { do_log(fd, p + 4, head_end, body); }
        else if (!strncmp(p, "list/", 5)) { do_list(fd, p + 5); }
        else if (!strncmp(p, "scan/", 5)) { do_scan(fd, p + 5); }
        else if (!strncmp(p, "file/", 5)) { do_file(fd, p + 5, range, head_only); }
        else { reply(fd, 404, "{\"error\":\"notfound\"}"); }
    }
    free(buf);
}

static void *worker(void *arg) {
    int fd = (int)(intptr_t)arg;
    serve(fd);
#ifndef TV
    /* у nacl_io shutdown позначає сокет зіпсованим, а close і так дописує все, що лишилося в черзі */
    shutdown(fd, SHUT_WR);
#endif
    close(fd);
    pthread_mutex_lock(&lock);
    threads--;
    pthread_mutex_unlock(&lock);
    return 0;
}

/* Готові: port — де слухаємо, 0 — не вийшло. */
static void announce(int port);

static int run(const char *key, int port) {
    struct sockaddr_in a;
    pthread_attr_t attr;
    pthread_t id;
    int ls = -1, fd, on = 1, i, busy;
    snprintf(token, sizeof token, "%s", key);
    if (strlen(token) < 3) { announce(0); return 1; }
#ifndef TV
    signal(SIGPIPE, SIG_IGN);
#endif
    for (i = 0; i < 10; i++) {
        ls = socket(AF_INET, SOCK_STREAM, 0);
        if (ls < 0) { break; }
        setsockopt(ls, SOL_SOCKET, SO_REUSEADDR, &on, sizeof on);
        memset(&a, 0, sizeof a);
        a.sin_family = AF_INET;
        a.sin_port = htons((uint16_t)(port + i));
        a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        if (!bind(ls, (struct sockaddr *)&a, sizeof a) && !listen(ls, 16)) { break; }
        close(ls);
        ls = -1;
    }
    if (ls < 0) { announce(0); return 1; }
    announce(port + i);
    pthread_attr_init(&attr);
    pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
    pthread_attr_setstacksize(&attr, 256 * 1024);
    for (;;) {
        fd = accept(ls, 0, 0);
        if (fd < 0) {
            if (errno == EINTR || errno == ECONNABORTED) { continue; }
            break;
        }
        pthread_mutex_lock(&lock);
        busy = threads >= MAX_THREADS;
        if (!busy) { threads++; }
        pthread_mutex_unlock(&lock);
        if (!busy && pthread_create(&id, &attr, worker, (void *)(intptr_t)fd)) {
            pthread_mutex_lock(&lock);
            threads--;
            pthread_mutex_unlock(&lock);
            busy = 1;
        }
        if (busy) { note("забагато запитів одночасно"); reply_error(fd, SMB_EOTHER); close(fd); }
    }
    close(ls);
    announce(0);
    return 1;
}

#ifdef TV
#include "nacl_io/nacl_io.h"
#include "ppapi/c/pp_errors.h"
#include "ppapi/c/pp_module.h"
#include "ppapi/c/ppb.h"
#include "ppapi/c/ppb_messaging.h"
#include "ppapi/c/ppb_var.h"
#include "ppapi/c/ppp.h"
#include "ppapi/c/ppp_instance.h"

static PPB_GetInterface browser;
static PP_Instance page;
static char page_key[64];

static void announce(int port) {
    /* VarFromUtf8 і PostMessage однакові в усіх цих версіях */
    const struct PPB_Var_1_2 *var = browser(PPB_VAR_INTERFACE_1_2);
    const struct PPB_Messaging_1_0 *messaging = browser(PPB_MESSAGING_INTERFACE_1_0);
    struct PP_Var v;
    char msg[32];
    if (!var) { var = (const struct PPB_Var_1_2 *)browser(PPB_VAR_INTERFACE_1_1); }
    if (!messaging) { messaging = (const struct PPB_Messaging_1_0 *)browser(PPB_MESSAGING_INTERFACE_1_2); }
    if (!var || !messaging) { return; }
    snprintf(msg, sizeof msg, "port:%d", port);
    v = var->VarFromUtf8(msg, (uint32_t)strlen(msg));
    messaging->PostMessage(page, v);
    var->Release(v);
}

static void *module_main(void *arg) {
    (void)arg;
    nacl_io_init_ppapi(page, browser);
    run(page_key, PORT);
    return 0;
}

static PP_Bool did_create(PP_Instance instance, uint32_t argc, const char *argn[], const char *argv[]) {
    pthread_t id;
    uint32_t i;
    page = instance;
    for (i = 0; i < argc; i++) { if (!strcasecmp(argn[i], "key")) { snprintf(page_key, sizeof page_key, "%s", argv[i]); } }
    return pthread_create(&id, 0, module_main, 0) ? PP_FALSE : PP_TRUE;
}
static void did_destroy(PP_Instance instance) { (void)instance; }
static void did_change_view(PP_Instance instance, PP_Resource view) { (void)instance; (void)view; }
static void did_change_focus(PP_Instance instance, PP_Bool focus) { (void)instance; (void)focus; }
static PP_Bool handle_load(PP_Instance instance, PP_Resource loader) { (void)instance; (void)loader; return PP_FALSE; }

PP_EXPORT int32_t PPP_InitializeModule(PP_Module module, PPB_GetInterface get_interface) {
    (void)module;
    browser = get_interface;
    return PP_OK;
}
PP_EXPORT void PPP_ShutdownModule(void) { }
PP_EXPORT const void *PPP_GetInterface(const char *name) {
    static const struct PPP_Instance_1_1 instance = { did_create, did_destroy, did_change_view, did_change_focus, handle_load };
    return strcmp(name, PPP_INSTANCE_INTERFACE_1_1) ? 0 : &instance;
}
#else
static void announce(int port) { printf("port:%d\n", port); fflush(stdout); }
int main(int argc, char **argv) { return run(argc > 1 ? argv[1] : "", argc > 2 ? atoi(argv[2]) : PORT); }
#endif
