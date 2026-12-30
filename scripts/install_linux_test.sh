#!/bin/sh
# `scripts/install-linux.sh` puts its three files into place, brings them up to date and takes them away again, and leaves
# alone what it did not put there. Works in a folder of its own and builds nothing.
set -eu
cd "$(dirname "$0")/.."
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
export HOME="$dir/home with space" XDG_DATA_HOME="$dir/data"
unset NAPKIN_BIN_DIR
bin="$HOME/.local/bin"
entry=$XDG_DATA_HOME/applications/napkin-canvas.desktop
icon=$XDG_DATA_HOME/icons/hicolor/scalable/apps/napkin-canvas.svg
mkdir -p "$bin"
for v in 1 2; do
	printf '#!/bin/sh\necho "napkin %s"\n' "$v" >"$dir/napkin$v"
	chmod +x "$dir/napkin$v"
done
printf '#!/bin/sh\necho "another program"\n' >"$dir/stranger"

fail() {
	echo "FAIL  $1" >&2
	sed 's/^/      /' "$dir/said" >&2
	exit 1
}
does() { scripts/install-linux.sh "$@" >"$dir/said" 2>&1; }
# Nothing half done stays
tidy() { [ -z "$(find "$bin" "$XDG_DATA_HOME" -name '.n*' 2>/dev/null)" ]; }

cp "$dir/stranger" "$bin/napkin"
if does -b "$dir/napkin1"; then fail "installed over another program"; fi
cmp -s "$dir/stranger" "$bin/napkin" || fail "another program did not survive the install"
[ ! -e "$entry" ] && [ ! -e "$icon" ] && tidy || fail "a refused install left files"
if does -r; then fail "-r says it removed another program"; fi
cmp -s "$dir/stranger" "$bin/napkin" || fail "another program did not survive -r"
echo "ok    another program of that name survives install and -r"

rm "$bin/napkin"
ln -s "$dir/stranger" "$bin/napkin"
if does -b "$dir/napkin1"; then fail "installed over a link"; fi
does -r || true
[ -L "$bin/napkin" ] && [ -f "$dir/stranger" ] || fail "a link did not survive"
rm "$bin/napkin"
echo "ok    and so does a link"

does -b "$dir/napkin1" || fail "does not install"
cmp -s "$dir/napkin1" "$bin/napkin" && [ -x "$bin/napkin" ] && [ -f "$icon" ] && grep -qF "$bin/napkin" "$entry" && tidy || fail "not all is in place"
does -b "$dir/napkin2" || fail "does not replace its own"
cmp -s "$dir/napkin2" "$bin/napkin" && tidy || fail "the new one is not in place"
echo "ok    it installs, and replaces what it installed"

NAPKIN_BIN_DIR="$dir/elsewhere" does -b "$dir/napkin1" || fail "does not install into another folder"
does -b "$dir/napkin1" || fail "forgot the first folder"
NAPKIN_BIN_DIR="$dir/elsewhere" does -b "$dir/napkin2" || fail "forgot the other folder"

cp "$dir/stranger" "$bin/napkin"
if does -b "$dir/napkin1"; then fail "installed over a program that took its place"; fi
if does -r; then fail "-r says it removed a program that took its place"; fi
cmp -s "$dir/stranger" "$bin/napkin" || fail "a program that took its place did not survive"
[ ! -e "$entry" ] && [ ! -e "$icon" ] || fail "-r left its own files"
echo "ok    a program that took its place later survives too"

rm "$bin/napkin"
does -b "$dir/napkin1" && does -r || fail "does not remove what it installed"
[ ! -e "$bin/napkin" ] && [ ! -e "$entry" ] && [ ! -e "$icon" ] || fail "-r left files"
NAPKIN_BIN_DIR="$dir/elsewhere" does -r || fail "does not remove the other"
[ ! -e "$dir/elsewhere/napkin" ] && [ ! -e "$XDG_DATA_HOME/napkin-canvas" ] || fail "-r left the other, or the list"
does -r || fail "a second -r fails"
echo "ok    -r takes away what it installed, and no more"

list=$XDG_DATA_HOME/napkin-canvas/installed
mkdir -p "$(dirname "$list")"
printf 'unrelated   file\n' >"$dir/original"
cp "$dir/original" "$dir/notes"
ln -s "$dir/notes" "$list"
does -r || true
cmp -s "$dir/original" "$dir/notes" || fail "removal wrote through the list symlink"
if does -b "$dir/napkin1"; then fail "installed with a linked list"; fi
[ -L "$list" ] && [ ! -e "$bin/napkin" ] || fail "a linked list was replaced or files installed"
rm "$list"
cp "$dir/original" "$list"
if does -b "$dir/napkin1"; then fail "installed over an unrelated list"; fi
does -r || true
cmp -s "$dir/original" "$list" || fail "changed an unrelated list"
echo "ok    an unrelated list and the target of a linked list survive"

rm "$list"
does -b "$dir/napkin1" || fail "could not prepare a real list"
mv "$list" "$dir/real"
ln -s "$dir/real" "$list"
if does -r; then fail "accepted a link to a real list"; fi
cmp -s "$dir/napkin1" "$bin/napkin" && [ -f "$entry" ] && [ -f "$icon" ] || fail "removed files before checking the list"
echo "ok    even a link to a valid list stops removal before it starts"
