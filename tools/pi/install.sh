#!/bin/sh
# Puts a Balloon Patrol icon on the desktop that launches start.sh from wherever
# this folder lives. Run it again after moving the folder.
# Usage: ./install.sh            add the desktop icon
#        ./install.sh remove     take it away again
set -eu

DIR="$(cd "$(dirname "$0")" && pwd)"
DESKTOP="$(xdg-user-dir DESKTOP 2>/dev/null || echo "$HOME/Desktop")"
ENTRY="$DESKTOP/balloon-patrol.desktop"
# 0.1.0 and 0.1.1 put the entry in the application menu instead; clear that out.
OLD_ENTRY="${XDG_DATA_HOME:-$HOME/.local/share}/applications/balloon-patrol.desktop"

case "${1:-install}" in
  install) ;;
  remove)
    rm -f "$ENTRY" "$OLD_ENTRY"
    echo "Removed $ENTRY"
    exit 0 ;;
  *) echo "usage: $0 [remove]" >&2; exit 2 ;;
esac

# The Exec line is quoted, so spaces are fine, but these characters would need
# escaping rules of their own; refuse them rather than write a broken entry.
case "$DIR" in
  *[\"\`\$\\%]*|*"
"*)
    echo "Move the folder to a path without \" \` \$ \\ % or line breaks, then run this again." >&2
    exit 1 ;;
esac

mkdir -p "$DESKTOP"
cat > "$ENTRY" <<EOF
[Desktop Entry]
Type=Application
Name=Balloon Patrol
Comment=Fly a little red fighter and pop the balloon animals
Exec="$DIR/start.sh"
Icon=$DIR/icon.png
Terminal=false
Categories=Game;
EOF
# Some file managers only launch desktop entries that are marked executable.
chmod +x "$ENTRY"
rm -f "$OLD_ENTRY"
echo "Put a Balloon Patrol icon on the desktop ($ENTRY)"
