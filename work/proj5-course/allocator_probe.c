/* Course-inspired malloc observation. Each size uses a fresh process.
 * The original lab3_2/lab3_3 sources are referenced in docs/COURSE.md.
 * smaps includes entire VMAs. It cannot isolate one malloc allocation.
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>
#include <unistd.h>
#ifdef VMOBSERVE_ACCESS_HEADER
#include "../common/pagemap_probe.h"
#define STUDENT_PAGES 1
#endif
#ifndef VMOBSERVE_ACCESS_HEADER
#define VMOBSERVE_ACCESS_HEADER "access_pattern.h"
#endif
#ifndef VMOBSERVE_ACCESS_NAME
#define VMOBSERVE_ACCESS_NAME "reference"
#endif
#include VMOBSERVE_ACCESS_HEADER
#ifndef COURSE_STEP_PAGES
#define COURSE_STEP_PAGES 1
#endif
_Static_assert(COURSE_STEP_PAGES == 1 || COURSE_STEP_PAGES == 2 ||
               COURSE_STEP_PAGES == 4 || COURSE_STEP_PAGES == 8, "invalid course stride");

#ifdef STUDENT_PAGES
/* Observe write targets and their neighbours without reading the block. */
static void observe_pages(const char *phase, uintptr_t address, size_t bytes,
                          size_t page, size_t written) {
    size_t n = (bytes + page - 1) / page;
    size_t candidates[] = {0, 1, COURSE_STEP_PAGES, n/4, n/2, n-1};
    size_t indices[6], count = 0;
    int mask[6];
    for (size_t j = 0; j < 6; ++j) {
        size_t i = candidates[j];
        if (i >= n) continue;
        size_t k = 0;
        while (k < count && indices[k] != i) ++k;
        if (k != count) continue;
        indices[count] = i;
        mask[count++] = i % COURSE_STEP_PAGES == 0 && i / COURSE_STEP_PAGES < written;
    }
    sample_pagemap(getpid(), phase, "parent", address, bytes, page, indices, NULL, mask, count);
}
#else
#define observe_pages(...) ((void)0)
#endif

struct faults { long minor, major; };
static void die(const char *message) { perror(message); exit(1); }
static struct faults faults(void) {
    struct rusage usage;
    if (getrusage(RUSAGE_SELF, &usage)) die("getrusage");
    return (struct faults){usage.ru_minflt, usage.ru_majflt};
}
static struct faults delta(struct faults before) {
    struct faults after = faults();
    return (struct faults){after.minor - before.minor, after.major - before.major};
}
static void write_all(int fd, const char *buffer, size_t length) {
    while (length) {
        ssize_t count = write(fd, buffer, length);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) die("write evidence");
        buffer += count;
        length -= (size_t)count;
    }
}
static void snapshot(const char *phase, uintptr_t address, size_t written,
                     struct faults action) {
    uintptr_t program_break = (uintptr_t)sbrk(0);
    if (program_break == (uintptr_t)-1) die("sbrk query");
    fprintf(stderr, "BEGIN phase=%s role=parent pid=%ld\n", phase, (long)getpid());
    int fd = open("/proc/self/smaps", O_RDONLY);
    if (fd < 0) die("open smaps");
    /* Low-level I/O and a static buffer avoid allocating observer heap blocks. */
    static char buffer[8192];
    ssize_t count;
    while ((count = read(fd, buffer, sizeof(buffer))) != 0) {
        if (count < 0 && errno == EINTR) continue;
        if (count < 0) die("read smaps");
        write_all(STDERR_FILENO, buffer, (size_t)count);
    }
    close(fd);
    fprintf(stderr, "END\n");
    printf("{\"kind\":\"sample\",\"phase\":\"%s\",\"role\":\"parent\","
           "\"pid\":%ld,\"address\":\"%" PRIxPTR "\",\"program_break\":\"%" PRIxPTR "\","
           "\"written_positions\":%zu,\"action_minor\":%ld,\"action_major\":%ld}\n",
           phase, (long)getpid(), address, program_break, written, action.minor, action.major);
}
int main(int argc, char **argv) {
    if (argc != 2) return 2;
    char *end;
    unsigned long kib = strtoul(argv[1], &end, 10);
    if (end == argv[1] || *end || (kib != 1 && kib != 256 && kib != 1024 && kib != 16384)) return 2;
    long page = sysconf(_SC_PAGESIZE);
    if (page <= 0) die("page size");
    setvbuf(stdout, NULL, _IONBF, 0);
    setvbuf(stderr, NULL, _IONBF, 0);
    size_t stride = (size_t)page * COURSE_STEP_PAGES;
    size_t bytes = kib * 1024, positions = (bytes + stride - 1) / stride;
    printf("{\"kind\":\"condition\","
#ifdef STUDENT_PAGES
           "\"probe_version\":3,\"pagemap_version\":1,\"step_pages\":%d,"
#else
           "\"probe_version\":2,"
#endif
           "\"allocator\":\"malloc\","
           "\"course_code\":\"" VMOBSERVE_ACCESS_NAME "\","
           "\"requested_kib\":%lu,\"page_bytes\":%ld,\"positions\":%zu,"
           "\"thp_policy\":\"system_default\",\"allocation_sequence\":\"fresh_process_single_block\"}\n",
#ifdef STUDENT_PAGES
           COURSE_STEP_PAGES,
#endif
           kib, page, positions);
    snapshot("before_alloc", 0, 0, (struct faults){0, 0});
    observe_pages("before_alloc", 0, bytes, (size_t)page, 0);
    struct faults before = faults();
    volatile unsigned char *memory = malloc(bytes);
    if (!memory) die("malloc");
    struct faults action = delta(before);
    uintptr_t address = (uintptr_t)memory;
    snapshot("allocated", address, 0, action);
    observe_pages("allocated", address, bytes, (size_t)page, 0);
    size_t limits[] = {(positions + 3) / 4, (positions + 1) / 2, positions};
    const char *phases[] = {"write_quarter", "write_half", "write_all"};
    size_t written = 0;
    for (size_t stage = 0; stage < 3; ++stage) {
        before = faults();
        written = course_touch(memory, stride, written, limits[stage]);
        action = delta(before);
        snapshot(phases[stage], address, written, action);
        observe_pages(phases[stage], address, bytes, (size_t)page, written);
    }
    size_t errors = 0;
    for (size_t i = 0; i < positions; ++i)
        if (memory[i * stride] != 7) ++errors;
    printf("{\"kind\":\"values\",\"checked_positions\":%zu,\"mismatches\":%zu,\"ok\":%s}\n",
           positions, errors, errors ? "false" : "true");
    before = faults();
    free((void *)memory);
    action = delta(before);
    /* The saved integer locates the former range. Freed memory is never read. */
    snapshot("freed", address, 0, action);
    observe_pages("freed", 0, bytes, (size_t)page, 0);
    /* Exit 0 means collection completed. The runner returns failure when the
     * recorded task counts/values fail, preserving all six stages for review. */
    return 0;
}
