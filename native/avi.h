/*
 * Покажчик великого AVI (OpenDML) складено зі шматків, розкиданих по файлу. Плеєр телевізора читає їх окремими
 * запитами й після кожного чекає близько секунди, тож такий фільм відкривався б хвилину. Тут шматки складаються
 * в один звичайний покажчик idx1, і плеєр бачить простий AVI. Відео лишається на своїх місцях, файл на диску не змінюється.
 */
#ifndef AVI_H
#define AVI_H
#include <stddef.h>
#include <stdint.h>

#define AVI_PARTS 16

typedef struct {
    uint64_t size;           /* розмір файлу, який бачить плеєр */
    uint64_t tail;           /* звідси замість файлу йде idx */
    uint8_t *head, *idx;     /* початок файлу з виправленим заголовком; новий покажчик */
    uint32_t head_len, idx_len;
    struct { uint64_t at; uint8_t b[8]; } gap[AVI_PARTS]; /* службове між частинами плеєр має пропустити */
    int gaps, pieces;
} avi_view;

/* Скільки байтів прочитано, менше нуля — помилка. Дані в *data до наступного виклику. */
typedef long (*avi_read)(void *arg, uint64_t at, uint32_t len, const uint8_t **data);

/* 1 — зібрано; 0 — файл звичайний або незрозумілий, віддавати його як є; менше нуля — помилка читання. */
int avi_build(avi_view *v, avi_read read, void *arg, uint64_t size);
void avi_free(avi_view *v);
/* Байти, які йдуть з пам'яті, або 0, якщо їх треба читати з файлу. */
const uint8_t *avi_ram(const avi_view *v, uint64_t at, uint64_t *len);
/* Виправляє щойно прочитані з файлу байти. */
void avi_patch(const avi_view *v, uint64_t at, uint8_t *data, size_t len);
#endif
