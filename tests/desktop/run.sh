#!/usr/bin/env bash
# Desktop suite: runs the real application under tauri-driver on a virtual
# display, with every directory it writes to moved under a throwaway root.
#
#   tests/desktop/run.sh [path/to/agent-console] [output-dir]
#
# Why HOME moves too, and not only XDG_*: on start-up the application installs
# its hooks in ~/.claude/settings.json and ~/.codex/hooks.json. Run against the
# real home, a test build would point the person's own agents at itself.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"

fail() {
  printf 'desktop tests: %s\n' "$*" >&2
  exit 2
}

under() { # under <path> <root>: is <path> strictly inside <root>?
  [[ -n "$2" && "$1" == "$2"/* ]]
}

warn() {
  printf 'desktop tests: %s\n' "$*" >&2
}

# mounts_under <root>: the mount points still inside <root>, deepest first,
# each ended by a NUL. Read from the kernel's table, which writes a space, a
# tab, a newline and a backslash in a path as \040, \011, \012 and \134.
mounts_under() {
  local root="$1" _id _parent _dev _fsroot point _rest
  [[ -r /proc/self/mountinfo ]] || return 0
  while read -r _id _parent _dev _fsroot point _rest; do
    point="${point//\\040/ }"
    point="${point//\\011/$'\t'}"
    point="${point//\\012/$'\n'}"
    point="${point//\\134/\\}"
    if under "$point" "$root"; then
      printf '%s\0' "$point"
    fi
  done </proc/self/mountinfo | sort -rz
}

# release_mounts <root>: unmount what the run left mounted inside <root>.
# The run's bus starts xdg-document-portal, which mounts a FUSE filesystem at
# $XDG_RUNTIME_DIR/doc; killed with the rest of the run, it can leave that
# mount behind, and a directory that is a mount point cannot be removed.
# Succeeds only when nothing is mounted inside <root> any more.
release_mounts() {
  local root="$1" point tool
  local -a points=()
  mapfile -d '' -t points < <(mounts_under "$root")
  for point in "${points[@]}"; do
    under "$point" "$root" || continue
    for tool in fusermount3 fusermount; do
      command -v "$tool" >/dev/null || continue
      # Lazy: the processes that held it are already gone.
      "$tool" -u -z "$point" 2>/dev/null && break
    done
  done
  mapfile -d '' -t points < <(mounts_under "$root")
  [[ ${#points[@]} -eq 0 ]]
}

# ---------------------------------------------------------------- inner stage
# Runs inside dbus-run-session and xvfb-run, with the isolated environment.
if [[ "${1:-}" == "--inner" ]]; then
  ROOT="${DESKTOP_TEST_ROOT:-}"
  [[ -n "$ROOT" && -d "$ROOT" ]] || fail "inner stage started without an isolation root"
  for name in HOME XDG_DATA_HOME XDG_CONFIG_HOME XDG_CACHE_HOME XDG_RUNTIME_DIR; do
    under "${!name:-}" "$ROOT" || fail "$name is not under $ROOT; refusing to start the application"
  done
  [[ -z "${WAYLAND_DISPLAY:-}" ]] || fail "WAYLAND_DISPLAY is set; the window would open on the real desktop"
  [[ -n "${DISPLAY:-}" ]] || fail "no virtual display"
  exec node "$HERE/index.mjs" "$2" "$3"
fi

# ---------------------------------------------------------------- outer stage
APP="${1:-$REPO/src-tauri/target/debug/agent-console}"
OUT="${2:-$HERE/out}"

[[ -x "$APP" ]] || fail "no application binary at $APP (build it: npm run tauri build -- --debug --no-bundle)"
APP="$(cd "$(dirname "$APP")" && pwd)/$(basename "$APP")"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"

for tool in node git dbus-run-session xvfb-run; do
  command -v "$tool" >/dev/null || fail "$tool not found (see tests/desktop/README.md)"
done
# Resolved now, with the real HOME: ~/.cargo/bin is where cargo installs it.
TAURI_DRIVER="$(command -v tauri-driver || true)"
[[ -n "$TAURI_DRIVER" ]] || TAURI_DRIVER="$HOME/.cargo/bin/tauri-driver"
[[ -x "$TAURI_DRIVER" ]] || fail "tauri-driver not found (cargo install tauri-driver --locked)"
NATIVE_DRIVER="$(command -v WebKitWebDriver || true)"
[[ -x "$NATIVE_DRIVER" ]] || fail "WebKitWebDriver not found (apt install webkitgtk-webdriver)"

ROOT="$(mktemp -d "${TMPDIR:-/tmp}/agent-console-desktop.XXXXXXXX")"
# The path as the kernel's mount table writes it: no symbolic link, no doubled
# slash. The clean-up compares mount points against it.
ROOT="$(cd "$ROOT" && pwd -P)"
RUN_PID=""

cleanup() {
  local code=$?
  trap - EXIT INT TERM
  if [[ -n "$RUN_PID" ]]; then
    # The run is its own session (setsid): one signal reaches the bus, the
    # virtual display, the driver, the application and its children.
    kill -TERM -- "-$RUN_PID" 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      kill -0 -- "-$RUN_PID" 2>/dev/null || break
      sleep 0.2
    done
    kill -KILL -- "-$RUN_PID" 2>/dev/null || true
  fi
  if [[ -n "${DESKTOP_TEST_KEEP:-}" ]]; then
    printf 'desktop tests: kept %s (DESKTOP_TEST_KEEP is set)\n' "$ROOT" >&2
  elif [[ -n "$ROOT" && -d "$ROOT" && "${ROOT##*/}" == agent-console-desktop.* ]]; then
    # A failure here is reported and nothing more: the exit code stays the
    # checks' own. Nothing is removed through a mount that is still there.
    if ! release_mounts "$ROOT"; then
      warn "left $ROOT behind: a filesystem is still mounted inside it (fusermount3 -u the mount point, then remove the directory)"
    elif ! rm -rf --one-file-system -- "$ROOT"; then
      warn "left $ROOT behind: it could not be removed"
    fi
  fi
  exit "$code"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir -p "$ROOT/home" "$ROOT/data" "$ROOT/config" "$ROOT/cache" "$ROOT/run" "$ROOT/bin"
chmod 700 "$ROOT/run"

# Simulated agent CLIs, first in the run's PATH: the suite never runs the
# real claude, codex or opencode, not even for the probes the application
# makes on its own (`codex login status`). They are not agents: each answers
# --version, and on a terminal prints one line, waits for one line and exits.
# Anything else (a status or login probe, with no terminal) is refused at
# once, so nothing waits on it.
for name in claude codex opencode; do
  cat >"$ROOT/bin/$name" <<'STUB'
#!/usr/bin/env bash
name="$(basename "$0")"
if [[ "${1:-}" == "--version" ]]; then
  # The simulated claude says it is the oldest release that sends the model
  # and the context window on its permission hook (2.1.345), so the
  # application installs for it the hooks it installs for a real one of that
  # age: the PermissionRequest approvals bridge among them, which a 0.0.0
  # never gets. The other two stay at 0.0.0.
  version="0.0.0"
  [[ "$name" == "claude" ]] && version="2.1.345"
  echo "$version (desktop suite stub of $name)"
  exit 0
fi
if [[ ! -t 0 ]]; then
  echo "desktop suite stub: not a real $name" >&2
  exit 1
fi
printf 'DESKTOP-SUITE-STUB-%s ready\n' "${name^^}"
IFS= read -r _ || true
printf 'DESKTOP-SUITE-STUB-%s bye\n' "${name^^}"
exit 0
STUB
  chmod 755 "$ROOT/bin/$name"
done

# A clean environment for the run: nothing of the real desktop session (its
# bus, its Wayland socket, its display) is inherited.
setsid env \
  -u WAYLAND_DISPLAY -u DISPLAY -u DBUS_SESSION_BUS_ADDRESS -u XAUTHORITY \
  HOME="$ROOT/home" \
  XDG_DATA_HOME="$ROOT/data" \
  XDG_CONFIG_HOME="$ROOT/config" \
  XDG_CACHE_HOME="$ROOT/cache" \
  XDG_RUNTIME_DIR="$ROOT/run" \
  XDG_SESSION_TYPE=x11 \
  GDK_BACKEND=x11 \
  WEBKIT_DISABLE_DMABUF_RENDERER=1 \
  LIBGL_ALWAYS_SOFTWARE=1 \
  NO_AT_BRIDGE=1 \
  PATH="$ROOT/bin:$PATH" \
  DESKTOP_TEST_ROOT="$ROOT" \
  DESKTOP_TEST_STUB_BIN="$ROOT/bin" \
  DESKTOP_TEST_REPO="$REPO" \
  DESKTOP_TEST_TAURI_DRIVER="$TAURI_DRIVER" \
  DESKTOP_TEST_NATIVE_DRIVER="$NATIVE_DRIVER" \
  dbus-run-session -- \
  xvfb-run --auto-servernum --server-args="-screen 0 ${DESKTOP_TEST_SCREEN:-1440x900}x24" \
  bash "$HERE/run.sh" --inner "$APP" "$OUT" &
RUN_PID=$!

set +e
wait "$RUN_PID"
CODE=$?
set -e
exit "$CODE"
