import { metadata, prefix, sheetPath, suffix } from "./workbooks.js";

// Trusted interpreter only. Never interpolate candidate text, flags, workbook
// bytes or paths into the host compiler. The candidate compiler runs after GO.
export const nativeSource = String.raw`
#include <sandbox.h>
#include <sys/file.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/resource.h>
#include <netinet/in.h>
#include <unistd.h>
#include <errno.h>
#include <string.h>
#include <stdint.h>
#include <stdlib.h>
#include <zlib.h>

enum { UNAVAILABLE=10, BUSY=11, INVALID=12, QUARANTINE=13, FUEL=14, MEMORY=15, OUTPUT=16, EXPANSION=17, ROWS=18 };
static void require(int ok, int code) { if (!ok) _exit(code); }
static void take(void *buf, size_t size) {
  while (size) {
    ssize_t n = read(0, buf, size);
    require(n > 0, INVALID);
    size -= n; buf = (char *)buf + n;
  }
}
static void send_all(const void *buf, size_t size) {
  while (size) {
    ssize_t n = write(1, buf, size);
    require(n > 0, UNAVAILABLE);
    size -= n; buf = (const char *)buf + n;
  }
}
static int denied(void) { return errno == EPERM || errno == EACCES; }
static void contain(void) {
  // The helper itself holds the kernel lease until process exit, including
  // after a lost parent. No PID reuse, timeout or stale-record reclamation.
  if (flock(3, LOCK_EX | LOCK_NB) == 0) close(4);
  else {
    require(errno == EWOULDBLOCK, UNAVAILABLE);
    close(3);
    if (flock(4, LOCK_EX | LOCK_NB)) _exit(errno == EWOULDBLOCK ? BUSY : UNAVAILABLE);
  }
  struct rlimit cpu = {5,5}, core = {0,0};
  require(!setrlimit(RLIMIT_CPU,&cpu) && !setrlimit(RLIMIT_CORE,&core), UNAVAILABLE);
  alarm(5);
  extern char **environ;
  require(!*environ, UNAVAILABLE);
  char *error = NULL;
  require(!sandbox_init("(version 1)(deny default (with no-log))",0,&error), UNAVAILABLE);
  require(open("/etc/hosts",O_RDONLY) < 0 && denied(), UNAVAILABLE);
  require(open("/dev/null",O_WRONLY) < 0 && denied(), UNAVAILABLE);
  int fd = socket(AF_INET,SOCK_STREAM,0);
  if (fd >= 0) {
    struct sockaddr_in addr = { .sin_len=sizeof(addr), .sin_family=AF_INET,
      .sin_addr.s_addr=htonl(INADDR_LOOPBACK) };
    require(bind(fd,(struct sockaddr *)&addr,sizeof(addr)) < 0 && denied(), UNAVAILABLE);
    close(fd);
  } else require(denied(), UNAVAILABLE);
  pid_t child = fork();
  if (!child) _exit(UNAVAILABLE);
  require(child < 0 && denied(), UNAVAILABLE);
  send_all("GO",2);
}

// All guest-dependent storage, including the inflater, has a fixed ceiling.
// No general allocator, imports, evaluation or backwards jumps in the guest.
static unsigned char input[262144], expanded[1048576], output[1048576];
static _Alignas(16) unsigned char pool[65536];
static size_t used, written, cursor, length;
static uint32_t fuel, memory_limit, output_limit;
static void charge(size_t n) { require(n <= fuel,FUEL); fuel -= n; }
static void *allocate(void *unused, unsigned count, unsigned size) {
  size_t n = (size_t)count * size;
  require(used <= memory_limit && n <= memory_limit - used, MEMORY);
  void *p = pool + used;
  used += (n+15)&~(size_t)15;
  return p;
}
static void release(void *unused, void *p) {}
static uint16_t u16(const unsigned char *p) { uint16_t n; memcpy(&n,p,2); return n; }
static uint32_t u32(const unsigned char *p) { uint32_t n; memcpy(&n,p,4); return n; }
static const char *names[] = {${[...metadata.map(([name]) => name), sheetPath].map(s => JSON.stringify(s)).join(",")}};
static const char *parts[] = {${metadata.map(([,part]) => JSON.stringify(part)).join(",")}};
static void unpack(size_t n) {
  require(n >= 22, INVALID);
  unsigned char *end = input+n-22;
  require(u32(end)==0x06054b50 && !u32(end+4) && !u16(end+20) &&
    u16(end+8)==5 && u16(end+10)==5, INVALID);
  size_t cd = u32(end+16), off = 0, total = 0;
  require(cd <= n-22 && u32(end+12)==n-22-cd, INVALID);
  size_t d = cd;
  for (int i=0; i<5; i++) {
    size_t k = strlen(names[i]);
    require(30+k <= cd-off && 46+k <= n-22-d, INVALID);
    unsigned char *h = input+off, *c = input+d;
    require(u32(h)==0x04034b50 && u32(c)==0x02014b50 && u16(h+4)==20 &&
      !u16(h+6) && u16(h+8)==8 && u16(h+26)==k && !u16(h+28) &&
      !memcmp(h+4,c+6,26) && !u32(c+32) && !u16(c+36) && !u32(c+38) &&
      u32(c+42)==off && !memcmp(h+30,names[i],k) && !memcmp(c+46,names[i],k), INVALID);
    size_t compressed = u32(h+18), bytes = u32(h+22);
    require(compressed <= cd-off-30-k, INVALID);
    require(bytes <= sizeof(expanded)-total, EXPANSION);
    charge(bytes);
    used = 0;
    z_stream z = {.zalloc=allocate,.zfree=release,.next_in=h+30+k,.avail_in=compressed,
                  .next_out=expanded,.avail_out=bytes};
    require(inflateInit2(&z,-15)==Z_OK, UNAVAILABLE);
    int status = inflate(&z,Z_FINISH);
    require(status == Z_STREAM_END && z.total_out==bytes && !z.avail_in &&
      crc32(0,expanded,bytes)==u32(h+14), INVALID);
    require(inflateEnd(&z)==Z_OK, INVALID);
    if (i<4) require(strlen(parts[i])==bytes && !memcmp(expanded,parts[i],bytes), INVALID);
    total += bytes; length = bytes;
    off += 30+k+compressed; d += 46+k;
  }
  require(off==cd && d==n-22, INVALID);
}
static void match(const char *s) {
  size_t n = strlen(s);
  require(n <= length-cursor && !memcmp(expanded+cursor,s,n),INVALID);
  cursor += n;
}
static int digit(void) { return cursor<length && expanded[cursor]>='0' && expanded[cursor]<='9'; }
static void emit(size_t start, size_t n, char delimiter) {
  require(n+1 <= output_limit-written, OUTPUT);
  memcpy(output+written, expanded+start, n); written += n; output[written++] = delimiter;
}
enum op { SIGNED, ABSOLUTE, NEGATE };
static enum op program[32];
static size_t instructions;
static void compile(char *source) {
  const char *schema = "sku A price B ";
  require(!strncmp(source,schema,strlen(schema)),QUARANTINE);
  char *next = source + strlen(schema);
  while (next) {
    char *word = strsep(&next," ");
    require(instructions < 32,QUARANTINE);
    if (!strcmp(word,"signed")) program[instructions++] = SIGNED;
    else if (!strcmp(word,"absolute")) program[instructions++] = ABSOLUTE;
    else if (!strcmp(word,"negate")) program[instructions++] = NEGATE;
    else _exit(QUARANTINE);
  }
}
static void read_rows(void) {
  match(${JSON.stringify(prefix)});
  size_t rows = 0;
  while (length-cursor > strlen(${JSON.stringify(suffix)})) {
    charge(1);
    require(++rows<=1000,ROWS);
    match("<row><c t=\"inlineStr\"><is><t>");
    size_t start = cursor;
    while (cursor<length && ((expanded[cursor]>='A' && expanded[cursor]<='Z') ||
           digit() || expanded[cursor]=='-')) cursor++;
    require(cursor>start && cursor-start<=32 && expanded[start]>='A',INVALID);
    emit(start,cursor-start,'\t');
    match("</t></is></c><c><v>");
    int credit = cursor<length && expanded[cursor]=='-';
    if (credit) cursor++;
    size_t dollars = cursor;
    while (digit()) cursor++;
    require(cursor>dollars && cursor-dollars<=8,INVALID);
    match(".");
    for (int i=0; i<2; i++) { require(digit(),INVALID); cursor++; }
    int negative = credit;
    for (size_t pc=0; pc<instructions; pc++) {
      charge(1);
      switch (program[pc]) {
        case SIGNED: negative = credit; break;
        case ABSOLUTE: negative = 0; break;
        case NEGATE: negative = !negative; break;
      }
    }
    if (negative) {
      require(written<output_limit, OUTPUT);
      output[written++]='-';
    }
    emit(dollars,cursor-dollars,'\n');
    match("</v></c></row>");
  }
  match(${JSON.stringify(suffix)});
  require(rows && cursor==length, INVALID);
  send_all(output,written);
}
int main(void) {
  contain();
  uint32_t header[5]; take(header,sizeof(header));
  uint32_t size = header[0], n = header[1];
  require(size && size<=256 && n && n<=sizeof(input),INVALID);
  char source[257]={0};
  take(source,size);
  fuel=header[2]; memory_limit=header[3]; output_limit=header[4];
  require(fuel && fuel<=2000000 && memory_limit && memory_limit<=sizeof(pool) &&
          output_limit && output_limit<=sizeof(output), INVALID);
  charge(size);
  require(!memchr(source,0,size),QUARANTINE);
  compile(source);
  take(input,n);
  charge(n);
  unpack(n);
  read_rows();
  return 0;
}
`;
