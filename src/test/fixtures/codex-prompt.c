/* VERIFIER (Isaac M.): models real Codex 0.159.2's startup update MENU, as seen in
 * the 30 Sep 08:18 incident scrollback: the menu is drawn with bracketed paste ON
 * and waits; Enter picks the highlighted default "Update now", which runs brew as a
 * child in Codex's foreground group, then prints the success line and exits.
 * Run 2 is a normal lazy-rollout TUI. argv: run dir, mode, uuid. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <termios.h>
#include <time.h>
#include <sys/wait.h>
static void record(const char *dir, int run, char c) {
  char path[4096]; snprintf(path, sizeof path, "%s/bytes-run%d", dir, run);
  FILE *f = fopen(path, "ab"); fwrite(&c, 1, 1, f); fclose(f);
}
int main(int argc, char **argv) {
  if (argc == 2 && !strcmp(argv[1], "--updater")) { sleep(2); return 0; }
  /* Workspace passes its startup update override even to a pinned executable. */
  if (argc != 6 || strcmp(argv[1], "-c") || strcmp(argv[2], "check_for_update_on_startup=false")) return 2;
  argv[2] = argv[0]; /* preserve the executable path for the fake updater */
  argv += 2;
  char path[4096], input[8192] = {0};
  snprintf(path, sizeof path, "%s/runs", argv[1]);
  FILE *f = fopen(path, "r"); int run = 0;
  if (f) { fscanf(f, "%d", &run); fclose(f); }
  f = fopen(path, "w"); fprintf(f, "%d", ++run); fclose(f);
  struct termios old, raw;
  tcgetattr(0, &old); raw = old; cfmakeraw(&raw); tcsetattr(0, TCSANOW, &raw);
  printf("\033[?2004h"); fflush(stdout);
  if (run == 1) {
    /* Hold on the first paint. The guard must work before Skip and the footer arrive. */
    printf("\r\n  Update available · 0.166.0 → 0.171.0\r\n  › 1. Update now (runs `brew upgrade --cask codex`)"); fflush(stdout);
    for (;;) { char c; if (read(0, &c, 1) != 1) return 1; record(argv[1], run, c); if (c == '\r') break; }
    printf("\033[?2004l\r\nUpdating Codex via `brew upgrade --cask codex`...\r\n"); fflush(stdout);
    pid_t updater = fork();
    if (updater == 0) {
      char exe[4096]; snprintf(exe, sizeof exe, "%s", argv[0]);
      char *base = strrchr(exe, '/'); if (!base) _exit(2); strcpy(base + 1, "brew");
      execl(exe, "brew", "--updater", (char *)0); _exit(2);
    }
    waitpid(updater, NULL, 0);
    printf("Update ran successfully! Please restart Codex.\r\n"); fflush(stdout);
    tcsetattr(0, TCSANOW, &old); return 0;
  }
  int created = 0, n = 0;
  printf("Codex fixture ready"); fflush(stdout);
  for (;;) {
    char c; if (read(0, &c, 1) != 1) break;
    record(argv[1], run, c);
    if (c != '\r') { if (n < (int)sizeof(input)-1) input[n++] = c; continue; }
    char *body = strstr(input, "\033[200~"), *end = strstr(input, "\033[201~");
    if (!body || !end) continue;
    *end = 0; body += 6;
    snprintf(path, sizeof path, "%s/rollout.jsonl", argv[1]);
    f = fopen(path, "a");
    if (!created) { fprintf(f, "{\"type\":\"session_meta\",\"payload\":{\"id\":\"%s\",\"cwd\":\"%s\",\"source\":\"cli\"}}\n", argv[3], argv[1]); created = 1; }
    struct timespec accepted; clock_gettime(CLOCK_REALTIME, &accepted);
    fprintf(f, "{\"timestamp\":%lld,\"type\":\"response_item\",\"payload\":{\"type\":\"message\",\"role\":\"user\",\"content\":[{\"type\":\"input_text\",\"text\":\"%s\"}]}}\n", (long long)accepted.tv_sec * 1000 + accepted.tv_nsec / 1000000, body);
    fclose(f); printf("Accepted"); fflush(stdout);
    n = 0; memset(input, 0, sizeof input);
  }
  tcsetattr(0, TCSANOW, &old); return 0;
}
