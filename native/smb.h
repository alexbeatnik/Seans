/*
 * Маленький SMB-клієнт: читає файли й дописує журнал. SMB 2.0.2 / 2.1, вхід NTLMv2 або гостем.
 * Одне з'єднання обслуговує один потік: запити йдуть по одному.
 */
#ifndef SMB_H
#define SMB_H
#include <stddef.h>
#include <stdint.h>

enum {
    SMB_OK = 0,
    SMB_ENET = -1,     /* NAS не відповідає або з'єднання обірвалося */
    SMB_EAUTH = -2,    /* логін чи пароль не підійшов */
    SMB_EDENIED = -3,  /* цьому логіну сюди не можна */
    SMB_ENOENT = -4,
    SMB_ESHARE = -5,   /* немає такої спільної папки */
    SMB_EOTHER = -6
};

typedef struct {
    int fd, wait, guest, must_sign, sign;
    uint16_t dialect;
    uint32_t credits, max_read, tid, status;
    uint64_t mid, sid;
    uint8_t key[16];
    char share[256], host[256];
    uint8_t *rx;
    size_t rxcap, rxlen;
} smb;

typedef struct { uint8_t id[16]; uint64_t size; int dir; } smb_file;
typedef void (*smb_entry)(void *arg, const char *name, int dir, uint64_t size, uint64_t mtime_ms);

int smb_connect(smb *s, const char *host, int port, const char *user, const char *pass);
void smb_close(smb *s);
/* Чи є на тому кінці мережевий диск, з яким ми вміємо говорити, і як він зветься (назва може бути порожня). Закриває fd. */
int smb_probe(int fd, char *name, size_t cap);
int smb_shares(smb *s, void (*each)(void *arg, const char *name), void *arg);
int smb_list(smb *s, const char *share, const char *path, smb_entry each, void *arg);
int smb_open(smb *s, const char *share, const char *path, smb_file *f);
/* Скільки байтів прочитано; 0 — кінець файлу, менше нуля — помилка. Дані в *data до наступного запиту. */
long smb_read(smb *s, const smb_file *f, uint64_t offset, uint32_t len, const uint8_t **data);
void smb_done(smb *s, const smb_file *f);
/* Дописує в кінець файлу, а якщо файлу немає, створює його. Коли він переріс би max, старішу половину прибирає. */
int smb_append(smb *s, const char *share, const char *path, const void *data, size_t len, uint32_t max);
#endif
