#include "hash.h"
#include <string.h>

#define ROL(x, n) (((x) << (n)) | ((x) >> (32 - (n))))
#define ROR(x, n) (((x) >> (n)) | ((x) << (32 - (n))))

typedef struct {
    uint32_t h[8];
    uint8_t buf[64];
    uint64_t total;
    void (*block)(uint32_t *h, const uint8_t *p);
    int big; /* порядок байтів довжини й результату */
} ctx;

static uint32_t le32(const uint8_t *p) { return p[0] | p[1] << 8 | p[2] << 16 | (uint32_t)p[3] << 24; }
static uint32_t be32(const uint8_t *p) { return (uint32_t)p[0] << 24 | p[1] << 16 | p[2] << 8 | p[3]; }

static void md4_block(uint32_t *h, const uint8_t *p) {
    static const uint8_t k2[16] = { 0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15 };
    static const uint8_t k3[16] = { 0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15 };
    static const uint8_t s[3][4] = { { 3, 7, 11, 19 }, { 3, 5, 9, 13 }, { 3, 9, 11, 15 } };
    uint32_t a = h[0], b = h[1], c = h[2], d = h[3], t;
    int i, r, k;
    for (i = 0; i < 48; i++) {
        r = i / 16;
        if (r == 0) { t = ((b & c) | (~b & d)); k = i; }
        else if (r == 1) { t = ((b & c) | (b & d) | (c & d)) + 0x5a827999u; k = k2[i - 16]; }
        else { t = (b ^ c ^ d) + 0x6ed9eba1u; k = k3[i - 32]; }
        t += a + le32(p + k * 4);
        a = d; d = c; c = b;
        b = ROL(t, s[r][i % 4]);
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d;
}

static void md5_block(uint32_t *h, const uint8_t *p) {
    static const uint32_t K[64] = {
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
        0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
        0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
        0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
        0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
        0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
        0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391 };
    static const uint8_t s[4][4] = { { 7, 12, 17, 22 }, { 5, 9, 14, 20 }, { 4, 11, 16, 23 }, { 6, 10, 15, 21 } };
    uint32_t a = h[0], b = h[1], c = h[2], d = h[3], t;
    int i, g;
    for (i = 0; i < 64; i++) {
        if (i < 16) { t = (b & c) | (~b & d); g = i; }
        else if (i < 32) { t = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
        else if (i < 48) { t = b ^ c ^ d; g = (3 * i + 5) % 16; }
        else { t = c ^ (b | ~d); g = (7 * i) % 16; }
        t += a + K[i] + le32(p + g * 4);
        a = d; d = c; c = b;
        b += ROL(t, s[i / 16][i % 4]);
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d;
}

static void sha256_block(uint32_t *h, const uint8_t *p) {
    static const uint32_t K[64] = {
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2 };
    uint32_t w[64], v[8], t1, t2;
    int i;
    for (i = 0; i < 16; i++) { w[i] = be32(p + i * 4); }
    for (; i < 64; i++) {
        t1 = w[i - 15]; t2 = w[i - 2];
        w[i] = w[i - 16] + (ROR(t1, 7) ^ ROR(t1, 18) ^ (t1 >> 3)) + w[i - 7] + (ROR(t2, 17) ^ ROR(t2, 19) ^ (t2 >> 10));
    }
    memcpy(v, h, sizeof v);
    for (i = 0; i < 64; i++) {
        t1 = v[7] + (ROR(v[4], 6) ^ ROR(v[4], 11) ^ ROR(v[4], 25)) + ((v[4] & v[5]) ^ (~v[4] & v[6])) + K[i] + w[i];
        t2 = (ROR(v[0], 2) ^ ROR(v[0], 13) ^ ROR(v[0], 22)) + ((v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]));
        memmove(v + 1, v, 7 * sizeof *v);
        v[4] += t1;
        v[0] = t1 + t2;
    }
    for (i = 0; i < 8; i++) { h[i] += v[i]; }
}

static void start(ctx *c, void (*block)(uint32_t *, const uint8_t *)) {
    static const uint32_t md[4] = { 0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476 };
    static const uint32_t sha[8] = { 0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19 };
    memset(c, 0, sizeof *c);
    c->block = block;
    c->big = block == sha256_block;
    memcpy(c->h, c->big ? sha : md, c->big ? sizeof sha : sizeof md);
}

static void add(ctx *c, const uint8_t *p, size_t len) {
    size_t have = c->total % 64, n;
    c->total += len;
    while (len) {
        if (!have && len >= 64) { c->block(c->h, p); p += 64; len -= 64; continue; }
        n = 64 - have < len ? 64 - have : len;
        memcpy(c->buf + have, p, n);
        have += n; p += n; len -= n;
        if (have == 64) { c->block(c->h, c->buf); have = 0; }
    }
}

static void finish(ctx *c, uint8_t *out) {
    static const uint8_t pad[64] = { 0x80 };
    uint64_t bits = c->total * 8;
    uint8_t tail[8];
    int i, words = c->big ? 8 : 4;
    for (i = 0; i < 8; i++) { tail[i] = (uint8_t)(bits >> (c->big ? 56 - 8 * i : 8 * i)); }
    add(c, pad, 1 + (119 - c->total % 64) % 64);
    add(c, tail, 8);
    for (i = 0; i < words * 4; i++) { out[i] = (uint8_t)(c->h[i / 4] >> (c->big ? 24 - 8 * (i % 4) : 8 * (i % 4))); }
}

static void hmac(void (*block)(uint32_t *, const uint8_t *), size_t size, const uint8_t *key, size_t klen,
                 const uint8_t *a, size_t alen, const uint8_t *b, size_t blen, uint8_t *out) {
    uint8_t k[64] = { 0 }, pad[64];
    ctx c;
    int i;
    if (klen > 64) { start(&c, block); add(&c, key, klen); finish(&c, k); } else { memcpy(k, key, klen); }
    for (i = 0; i < 64; i++) { pad[i] = k[i] ^ 0x36; }
    start(&c, block); add(&c, pad, 64); add(&c, a, alen); if (blen) { add(&c, b, blen); } finish(&c, out);
    for (i = 0; i < 64; i++) { pad[i] = k[i] ^ 0x5c; }
    memcpy(k, out, size);
    start(&c, block); add(&c, pad, 64); add(&c, k, size); finish(&c, out);
}

void md4(const uint8_t *data, size_t len, uint8_t out[16]) { ctx c; start(&c, md4_block); add(&c, data, len); finish(&c, out); }
void hmac_md5(const uint8_t *key, size_t klen, const uint8_t *a, size_t alen, const uint8_t *b, size_t blen, uint8_t out[16]) {
    hmac(md5_block, 16, key, klen, a, alen, b, blen, out);
}
void hmac_sha256(const uint8_t *key, size_t klen, const uint8_t *data, size_t len, uint8_t out[32]) {
    hmac(sha256_block, 32, key, klen, data, len, 0, 0, out);
}
