Balloon Patrol on a Raspberry Pi 5
==================================

Needs Raspberry Pi OS (64-bit) with the desktop. Chromium and Python 3 are
already included. Nothing needs installing or compiling.

1. Copy balloon-patrol.tar.gz to the Pi (for example to your home folder)
   and unpack it in a terminal:

       tar -xzf balloon-patrol.tar.gz
       cd balloon-patrol

2. Start the game:

       ./start.sh          (low detail, the default)
       ./start.sh high     (full detail, probably too slow on a Pi)

   Chromium opens full screen in a window of its own, even if Chromium is
   already open. Press F11 to leave full screen; closing that window stops
   the game.

3. To start it from the menu instead, run this once in the same folder:

       ./install.sh

   Balloon Patrol then appears under Games in the application menu, with
   its own icon, and starts at low detail. If you move or rename the folder,
   run ./install.sh again. ./install.sh remove takes the menu entry away.

4. The HUD shows the frame rate (FPS). 30 or more plays smoothly.

If the picture is very slow, check that chrome://gpu in Chromium says
"WebGL2: Hardware accelerated".

Controls
  Arrows      stick (up = nose down, down = nose up, left/right = roll)
  = / -       throttle up / down
  Space       fire (the dragon breathes fire)
  1 to 9      views: 1 cockpit, 2 chase, 3 left, 4 front, 5 right,
              6 above, 7 below, 8 fly-by, 9 orbit
  R           realistic flight on / off
  D           swap the aeroplane for the dragon (throttle right down to hover)
  Enter       restart

Sound starts with the first key press.
