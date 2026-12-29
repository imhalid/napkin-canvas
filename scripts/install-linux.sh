#!/bin/sh
# Puts napkin into ~/.local for this user: the command, and Napkin Canvas with its icon among the desktop's programs.
#
#   scripts/install-linux.sh [-b BINARY]     builds it first, unless a BINARY is given
#   scripts/install-linux.sh -r              takes the three files away again; boards and ~/.napkin stay
#
# XDG_DATA_HOME stands for ~/.local/share and NAPKIN_BIN_DIR for ~/.local/bin. It does not use sudo.
# It keeps a list of what it put there, and replaces and removes only files that are still as it left them.
set -eu

binary=""
remove=""
while getopts "b:rh" flag; do
	case "$flag" in
	b) binary=$OPTARG ;;
	r) remove=1 ;;
	h)
		sed -n '2,8s/^# \{0,1\}//p' "$0"
		exit 0
		;;
	*) exit 2 ;;
	esac
done

if [ "$(uname)" != Linux ]; then
	echo "error: this is for Linux; on a Mac use install.sh or scripts/build-app.sh" >&2
	exit 1
fi
case "$binary" in "" | /*) ;; *) binary=$PWD/$binary ;; esac
cd "$(dirname "$0")/.."

data=${XDG_DATA_HOME:-$HOME/.local/share}
program=${NAPKIN_BIN_DIR:-$HOME/.local/bin}/napkin
entry=$data/applications/napkin-canvas.desktop
icon=$data/icons/hicolor/scalable/apps/napkin-canvas.svg
# A line for each file: its SHA-256 and its path
list=$data/napkin-canvas/installed

is_there() { [ -e "$1" ] || [ -L "$1" ]; }
valid_list() {
	[ ! -L "$data/napkin-canvas" ] || return 1
	is_there "$list" || return 0
	[ ! -L "$list" ] && [ -f "$list" ] && [ "$(stat -c '%u:%h' "$list")" = "$(id -u):1" ] || return 1
	awk '
		length($1) != 64 || $1 !~ /^[0-9a-f]+$/ || substr($0, 65, 1) != " " { exit 1 }
		! /\/(napkin|applications\/napkin-canvas[.]desktop|icons\/hicolor\/scalable\/apps\/napkin-canvas[.]svg)$/ { exit 1 }
		END { if (!NR) exit 1 }
	' "$list"
}
check_list() {
	valid_list || { echo "error: $list is not a regular install list belonging to this user" >&2; exit 1; }
}
check_list
line_of() { printf '%s %s\n' "$(sha256sum <"$1" | cut -d' ' -f1)" "$2"; }
is_ours() { [ ! -L "$1" ] && [ -f "$1" ] && [ -f "$list" ] && grep -qxF -e "$(line_of "$1" "$1")" "$list"; }
# What the list says about files in other places
other_lines() {
	[ ! -f "$list" ] || while IFS= read -r record; do
		case "${record#* }" in "$program" | "$entry" | "$icon") ;; *) printf '%s\n' "$record" ;; esac
	done <"$list"
}

# A cache of icons that is there would hide a new one; none is made where there was none.
tell_desktop() {
	icons=$data/icons/hicolor
	touch "$icons"
	if [ -e "$icons/icon-theme.cache" ] && command -v gtk-update-icon-cache >/dev/null; then gtk-update-icon-cache -q -t -f "$icons" || true; fi
}

staged=""
staged_data=""
trap '[ -z "$staged" ] || rm -rf "$staged"; [ -z "$staged_data" ] || rm -rf "$staged_data"' EXIT
trap 'exit 1' HUP INT TERM

if [ -n "$remove" ]; then
	kept=0
	for file in "$program" "$entry" "$icon"; do
		if is_ours "$file"; then
			rm -f "$file"
			echo "Removed $file"
		elif is_there "$file"; then
			echo "Left $file: this script did not put it there, or it was changed since" >&2
			kept=1
		fi
	done
	if [ -f "$list" ]; then
		staged_data=$(mktemp -d "$(dirname "$list")/.new.XXXXXX")
		other_lines >"$staged_data/list"
		if [ -s "$staged_data/list" ]; then
			mv -T "$staged_data/list" "$list"
		else
			rm -f "$list" "$staged_data/list"
			rmdir "$staged_data"
			staged_data=""
			rmdir "$(dirname "$list")" 2>/dev/null || true
		fi
	fi
	[ ! -d "$data/icons/hicolor" ] || tell_desktop
	exit "$kept"
fi

refuse_strangers() {
	strange=""
	for file in "$program" "$entry" "$icon"; do
		if is_there "$file" && ! is_ours "$file"; then
			echo "error: $file is there already, and this script did not put it there, or it was changed since" >&2
			strange=1
		fi
	done
	[ -z "$strange" ] || {
		echo "Nothing was installed. Move it away and run this again, or give another folder for the program in NAPKIN_BIN_DIR" >&2
		exit 1
	}
}
refuse_strangers

if [ -z "$binary" ]; then
	scripts/build.sh
	binary=$PWD/target/release/napkin
fi
version=$("$binary" --version)

check_list
mkdir -p "$(dirname "$program")" "$(dirname "$entry")" "$(dirname "$icon")" "$(dirname "$list")"
# Each on the disk it goes to, so that it can be moved into place: whole or not at all, and a napkin that runs keeps the
# file it was started from.
staged=$(mktemp -d "$(dirname "$program")/.napkin.XXXXXX")
staged_data=$(mktemp -d "$(dirname "$list")/.new.XXXXXX")
cp "$binary" "$staged/program"
cp packaging/macos/icon.svg "$staged_data/icon"
# Desktops do not all look into ~/.local/bin, so the entry has the whole path, quoted as its format wants it.
quoted=$(printf '%s' "$program" | sed 's/[\\"`$]/\\\\&/g; s/%/%%/g; s/[\\&|]/\\&/g')
sed "s|@NAPKIN@|\"$quoted\"|" packaging/linux/napkin-canvas.desktop >"$staged_data/entry"
chmod 755 "$staged/program"
chmod 644 "$staged_data/icon" "$staged_data/entry"

{
	other_lines
	line_of "$staged/program" "$program"
	line_of "$staged_data/entry" "$entry"
	line_of "$staged_data/icon" "$icon"
} >"$staged_data/list"
refuse_strangers
# Until all three are in place both the old and the new ones are known, or a stop in between would leave strangers
[ ! -f "$list" ] || cat "$list" >"$staged_data/both"
cat "$staged_data/list" >>"$staged_data/both"
mv -T "$staged_data/both" "$list"
mv -T "$staged/program" "$program"
mv -T "$staged_data/icon" "$icon"
mv -T "$staged_data/entry" "$entry"
mv -T "$staged_data/list" "$list"
tell_desktop
echo "Installed $version: $program"
echo "It is in the launcher as Napkin Canvas, and \`napkin open\` starts it from a terminal."
