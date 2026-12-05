/* Lane 258: an actual foreground executable with a tiny bracketed-paste TUI.
 * No provider/network access. argv: run directory, mode, conversation UUID. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <termios.h>
#include <sys/wait.h>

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
  if ((!strcmp(argv[2], "update") && run == 1) || !strcmp(argv[2], "twice")) {
    printf("Update available! Run brew upgrade --cask codex\033[?2004h"); fflush(stdout);
    /* Leave enough time for the real process census to observe this updater. */
    pid_t updater = fork();
    if (updater == 0) {
      char executable[4096]; snprintf(executable, sizeof executable, "%s", argv[0]);
      char *base = strrchr(executable, '/'); if (!base) _exit(2); strcpy(base + 1, "brew");
      execl(executable, "brew", "--updater", (char *)0); _exit(2);
    }
    waitpid(updater, NULL, 0);
    printf("Update ran successfully! Please restart Codex.\033[?2004l"); fflush(stdout);
    tcsetattr(0, TCSANOW, &old); return 0;
  }
  snprintf(path, sizeof path, "%s/rollout.jsonl", argv[1]);
  f = fopen(path, "w");
  fprintf(f, "{\"type\":\"session_meta\",\"payload\":{\"id\":\"%s\",\"cwd\":\"%s\",\"source\":\"cli\"}}\n", argv[3], argv[1]);
  fclose(f);
  printf("Codex fixture ready\033[?2004h"); fflush(stdout);
  int n = 0, enters = 0;
  for (;;) {
    char c; if (read(0, &c, 1) != 1) break;
    snprintf(path, sizeof path, "%s/bytes", argv[1]);
    f = fopen(path, "ab"); fwrite(&c, 1, 1, f); fclose(f);
    if (c != '\r') { if (n < (int)sizeof(input)-1) input[n++] = c; continue; }
    ++enters;
    if (!strcmp(argv[2], "all") || (!strcmp(argv[2], "first") && enters == 1)) continue;
    char *body = strstr(input, "\033[200~");
    char *end = strstr(input, "\033[201~");
    if (!body || !end) continue;
    *end = 0; body += 6;
    snprintf(path, sizeof path, "%s/rollout.jsonl", argv[1]);
    f = fopen(path, "a");
    /* Fixtures use a simple ASCII brief; no JSON escaping needed. */
    fprintf(f, "{\"type\":\"response_item\",\"payload\":{\"type\":\"message\",\"role\":\"user\",\"content\":[{\"type\":\"input_text\",\"text\":\"%s\"}]}}\n", body);
    fclose(f); printf("Accepted"); fflush(stdout);
    n = 0; memset(input, 0, sizeof input);
  }
  tcsetattr(0, TCSANOW, &old); return 0;
}
