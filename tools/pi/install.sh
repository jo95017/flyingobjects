#!/bin/sh
# Adds Balloon Patrol to the desktop's application menu (Games), launching
# start.sh from wherever this folder lives. Run it again after moving the folder.
# Usage: ./install.sh            add the menu entry
#        ./install.sh remove     take it away again
set -eu

DIR="$(cd "$(dirname "$0")" && pwd)"
APPS="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
ENTRY="$APPS/balloon-patrol.desktop"

case "${1:-install}" in
  install) ;;
  remove)
    rm -f "$ENTRY"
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

mkdir -p "$APPS"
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
echo "Added Balloon Patrol to the Games menu ($ENTRY)"
