#!/bin/sh
# Type-checks the Rust code for Windows from macOS. The bundled SQLite and the
# Windows resource file need Windows C headers and llvm-rc, which macOS lacks;
# cargo check never links, so stand-ins that only create their output files
# are enough to get past the build scripts.
set -e

stubs=$(mktemp -d)
trap 'rm -rf "$stubs"' EXIT

cat > "$stubs/windows-cc" <<'STUB'
#!/bin/sh
prev=""
for a in "$@"; do
  [ "$prev" = "-o" ] && touch "$a"
  case "$a" in
    /OUT:*|-out:*) touch "${a#*:}" ;;
    *.a|*.lib) [ "$prev" != "-o" ] && touch "$a" ;;
  esac
  prev="$a"
done
exit 0
STUB

cat > "$stubs/llvm-rc" <<'STUB'
#!/bin/sh
prev=""
for a in "$@"; do
  [ "$prev" = "/fo" ] && touch "$a"
  prev="$a"
done
exit 0
STUB

chmod +x "$stubs/windows-cc" "$stubs/llvm-rc"

cd "$(dirname "$0")/../src-tauri"
PATH="$stubs:$PATH" \
  CC_x86_64_pc_windows_msvc="$stubs/windows-cc" \
  AR_x86_64_pc_windows_msvc="$stubs/windows-cc" \
  cargo check --target x86_64-pc-windows-msvc --all-targets "$@"
