/* Хеші, без яких немає входу в SMB: NTLMv2 потребує MD4 і HMAC-MD5, підпис запитів HMAC-SHA256. */
#ifndef HASH_H
#define HASH_H
#include <stddef.h>
#include <stdint.h>

void md4(const uint8_t *data, size_t len, uint8_t out[16]);
void hmac_md5(const uint8_t *key, size_t klen, const uint8_t *a, size_t alen, const uint8_t *b, size_t blen, uint8_t out[16]);
void hmac_sha256(const uint8_t *key, size_t klen, const uint8_t *data, size_t len, uint8_t out[32]);
#endif
