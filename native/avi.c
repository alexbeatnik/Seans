#include "avi.h"
#include <stdlib.h>
#include <string.h>

#define HEAD_MAX (1024 * 1024)
#define PIECE_MAX (4 * 1024 * 1024)
#define AHEAD (512 * 1024)
#define STREAMS 32
#define ENTRIES_MAX (2 * 1024 * 1024) /* 32 МБ пам'яті; фільмові на три години з двома доріжками треба вчетверо менше */

typedef struct { avi_read read; void *arg; uint64_t size, at; uint32_t len, cap; uint8_t *p; int err; } reader;
typedef struct { uint32_t off, size; } entry;
typedef struct { uint32_t super; uint8_t id[4]; entry *e; uint32_t n, cap, next; } stream;

static uint32_t g16(const uint8_t *p) { return (uint32_t)(p[0] | p[1] << 8); }
static uint32_t g32(const uint8_t *p) { return g16(p) | g16(p + 2) << 16; }
static uint64_t g64(const uint8_t *p) { return g32(p) | (uint64_t)g32(p + 4) << 32; }
static void p32(uint8_t *p, uint32_t x) { int i; for (i = 0; i < 4; i++) { p[i] = (uint8_t)(x >> (8 * i)); } }
static int is(const uint8_t *p, const char *name) { return !memcmp(p, name, 4); }

/* Байти файлу, чинні до наступного виклику. Якщо їх просять поспіль, читає із запасом: шматки часто лежать поруч. */
static const uint8_t *need(reader *r, uint64_t at, uint32_t len) {
    uint32_t want = len, have = 0;
    const uint8_t *d;
    uint8_t *p;
    long n;
    int follows = r->len && at >= r->at && at - r->at <= r->len;
    if (follows && len <= r->len - (at - r->at)) { return r->p + (at - r->at); }
    if (len > r->size || at > r->size - len) { return 0; }
    if (follows && want < AHEAD) { want = AHEAD; }
    if (want > r->size - at) { want = (uint32_t)(r->size - at); }
    r->len = 0;
    if (want > r->cap) {
        p = realloc(r->p, want);
        if (!p) { return 0; }
        r->p = p;
        r->cap = want;
    }
    while (have < want) {
        n = r->read(r->arg, at + have, want - have, &d);
        if (n < 0) { r->err = (int)n; }
        if (n <= 0 || (unsigned long)n > want - have) { return 0; }
        memcpy(r->p + have, d, (size_t)n);
        have += (uint32_t)n;
    }
    r->at = at;
    r->len = have;
    return r->p;
}

/* Де в заголовку покажчики доріжок. Кожна доріжка мусить мати свій, інакше новий покажчик її загубив би. */
static int streams(uint8_t *h, uint32_t from, uint32_t end, stream *s) {
    uint32_t q, w, len, sub, stop;
    int n = 0;
    for (q = from; q + 12 <= end; q += 8 + len + (len & 1)) {
        len = g32(h + q + 4);
        if (len > end - q - 8) { return 0; }
        if (is(h + q, "avih") && len >= 16) { h[q + 20] |= 0x10; } /* «покажчик є» */
        if (!is(h + q, "LIST") || !is(h + q + 8, "strl")) { continue; }
        if (n == STREAMS) { return 0; }
        s[n].super = 0;
        stop = q + 8 + len;
        for (w = q + 12; w + 8 <= stop; w += 8 + sub + (sub & 1)) {
            sub = g32(h + w + 4);
            if (sub > stop - w - 8) { return 0; }
            if (!is(h + w, "indx") || sub < 24 || g16(h + w + 8) != 4 || g16(h + w + 10)) { continue; }
            if (g32(h + w + 12) && g32(h + w + 12) <= (sub - 24) / 16) { s[n].super = w; }
        }
        if (!s[n].super) { return 0; }
        memcpy(s[n].id, h + s[n].super + 16, 4);
        n++;
    }
    return n;
}

/* Один шматок покажчика: дописує його записи до доріжки. */
static int piece(reader *r, stream *s, const uint8_t *super, uint64_t movi, uint64_t tail) {
    uint64_t at = g64(super), base, abs;
    uint32_t len = g32(super + 8), n, i, x, cap;
    const uint8_t *p;
    entry *e;
    if (len < 32 || len > PIECE_MAX) { len = 32; }
    p = need(r, at, len);
    if (!p || g32(p + 4) < 24 || g32(p + 4) > PIECE_MAX || g16(p + 8) != 2 || g16(p + 10) != 0x100) { return 0; }
    len = 8 + g32(p + 4);
    p = need(r, at, len);
    if (!p) { return 0; }
    n = g32(p + 12);
    base = g64(p + 20);
    if (n > (len - 32) / 8 || n > ENTRIES_MAX - s->n || base > tail) { return 0; }
    if (s->n + n > s->cap) {
        cap = s->n + n > s->cap * 2 ? s->n + n : s->cap * 2;
        e = realloc(s->e, cap * sizeof *e);
        if (!e) { return 0; }
        s->e = e;
        s->cap = cap;
    }
    for (i = 0, p += 32; i < n; i++, p += 8) {
        abs = base + g32(p);
        x = g32(p + 4);
        if (abs < movi + 12 || abs > tail || (x & 0x7fffffff) > tail - abs) { return 0; }
        s->e[s->n].off = (uint32_t)(abs - 8 - movi);
        s->e[s->n++].size = x;
    }
    return 1;
}

/* Записи всіх доріжок у тому порядку, у якому вони лежать у файлі. */
static uint8_t *merge(stream *s, int n, uint32_t total) {
    uint8_t *out = malloc(8 + (size_t)total * 16), *p = out;
    uint32_t i;
    int k, best;
    entry *e;
    if (!out) { return 0; }
    memcpy(p, "idx1", 4);
    p32(p + 4, total * 16);
    for (i = 0, p += 8; i < total; i++, p += 16) {
        best = -1;
        for (k = 0; k < n; k++) {
            if (s[k].next < s[k].n && (best < 0 || s[k].e[s[k].next].off < s[best].e[s[best].next].off)) { best = k; }
        }
        e = &s[best].e[s[best].next++];
        memcpy(p, s[best].id, 4);
        p32(p + 4, e->size >> 31 ? 0 : 0x10); /* ключовий кадр */
        p32(p + 8, e->off);
        p32(p + 12, e->size & 0x7fffffff);
    }
    return out;
}

static int build(avi_view *v, reader *r, stream *s, int *found) {
    struct { uint64_t at, end; } part[AVI_PARTS];
    uint64_t at, end, q, stop, hdrl = 0, hdrl_end = 0;
    uint32_t i, k, total = 0;
    const uint8_t *p;
    int parts = 0, n = 0, more;
    if (!need(r, 0, r->size < 65536 ? (uint32_t)r->size : 65536)) { return 0; }
    for (at = 0, more = 1; more && parts < AVI_PARTS; at = end) {
        p = need(r, at, 12);
        if (!p || !is(p, "RIFF") || !is(p + 8, at ? "AVIX" : "AVI ")) { break; }
        end = at + 8 + g32(p + 4);
        end += end & 1;
        for (q = at + 12, more = 0; !more && q + 12 <= end; q = stop) {
            p = need(r, q, 12);
            if (!p) { return 0; }
            stop = q + 8 + g32(p + 4);
            stop += stop & 1;
            if (!at && is(p, "LIST") && is(p + 8, "hdrl")) { hdrl = q; hdrl_end = stop; }
            if (!is(p, "LIST") || !is(p + 8, "movi")) { continue; }
            if (stop > r->size) { return 0; }
            part[parts].at = q;
            part[parts++].end = stop;
            more = 1;
            if (at) { continue; }
            /* перша частина: заголовок одразу каже, чи є що складати */
            if (!hdrl || q + 12 > HEAD_MAX) { return 0; }
            v->head_len = (uint32_t)q + 12;
            p = need(r, 0, v->head_len);
            v->head = p ? malloc(v->head_len) : 0;
            if (!v->head) { return 0; }
            memcpy(v->head, p, v->head_len);
            n = *found = streams(v->head, (uint32_t)hdrl + 12, (uint32_t)hdrl_end, s);
            if (!n) { return 0; }
        }
    }
    if (!parts || r->err) { return 0; }
    v->tail = part[parts - 1].end;
    if (v->tail > 0xffffffff) { return 0; }
    for (i = 0; i < (uint32_t)n; i++) {
        p = v->head + s[i].super + 8;
        for (k = 0; k < g32(p + 4); k++, v->pieces++) { if (!piece(r, &s[i], p + 24 + 16 * k, part[0].at + 8, v->tail)) { return 0; } }
        total += s[i].n;
        if (total > ENTRIES_MAX) { return 0; }
    }
    if (!total) { return 0; }
    v->idx_len = 8 + total * 16;
    v->size = v->tail + v->idx_len;
    if (v->size - 8 > 0xffffffff) { return 0; }
    v->idx = merge(s, n, total);
    if (!v->idx) { return 0; }
    for (i = 0; i < (uint32_t)n; i++) { memcpy(v->head + s[i].super, "JUNK", 4); }
    p32(v->head + 4, (uint32_t)(v->size - 8));
    p32(v->head + part[0].at + 4, (uint32_t)(v->tail - part[0].at - 8));
    for (i = 0; i + 1 < (uint32_t)parts; i++) {
        v->gap[i].at = part[i].end;
        memcpy(v->gap[i].b, "JUNK", 4);
        p32(v->gap[i].b + 4, (uint32_t)(part[i + 1].at + 12 - part[i].end - 8));
    }
    v->gaps = parts - 1;
    return 1;
}

int avi_build(avi_view *v, avi_read read, void *arg, uint64_t size) {
    reader r = { read, arg, size, 0, 0, 0, 0, 0 };
    stream s[STREAMS];
    int i, n = 0, ok;
    memset(v, 0, sizeof *v);
    memset(s, 0, sizeof s);
    ok = build(v, &r, s, &n);
    for (i = 0; i < n; i++) { free(s[i].e); }
    free(r.p);
    if (!ok) { avi_free(v); }
    return ok ? 1 : r.err;
}

void avi_free(avi_view *v) {
    free(v->head);
    free(v->idx);
    memset(v, 0, sizeof *v);
}

const uint8_t *avi_ram(const avi_view *v, uint64_t at, uint64_t *len) {
    if (at < v->head_len) { *len = v->head_len - at; return v->head + at; }
    if (at >= v->tail && at < v->size) { *len = v->size - at; return v->idx + (at - v->tail); }
    return 0;
}

void avi_patch(const avi_view *v, uint64_t at, uint8_t *data, size_t len) {
    int i, k;
    for (i = 0; i < v->gaps; i++) {
        for (k = 0; k < 8; k++) { if (v->gap[i].at + k >= at && v->gap[i].at + k - at < len) { data[v->gap[i].at + k - at] = v->gap[i].b[k]; } }
    }
}
