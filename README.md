# Balloon Patrol

A minimal flight simulator that runs in the browser. Fly a little red fighter
over farmland, lakes and mountains and pop the 22 cartoon-animal balloons
(pig, elephant, duck, cat, bear, frog, bunny, giraffe, penguin, octopus,
whale, lion, dinosaur and turtle).

## Setup

Needs Node 18+ (for the Three.js package) and Python 3 (for a static server).

```sh
npm install
npm run serve          # http://127.0.0.1:8765/
```

Open <http://127.0.0.1:8765/> in a desktop browser with WebGL 2.

## Controls

| Key | Action |
|-----|--------|
| ↑ / ↓ | Stick forward (nose down) / back (nose up) |
| ← / → | Roll left / right. The rudder is automatic, so banking turns the aeroplane. |
| = / - | More / less throttle (also numpad + / −) |
| Space | Fire the wing guns (on the dragon: breathe fire; on the Cobra: the chin gun) |
| F | Cobra only: fire rockets |
| 1 | Cockpit: instrument panel and reflector gunsight |
| 2 | Chase: above and behind |
| 3 / 4 / 5 | Left / front / right |
| 6 / 7 | Above / below |
| 8 | Fly-by: a fixed spectator the aeroplane passes |
| 9 | Orbit |
| R | Realistic flight on / off (arcade is the default) |
| D | Cycle the aeroplane, the green dragon and the AH-1W SuperCobra |
| Enter | Restart |

The engine (a V12 growl, with exhaust pops when you snap the throttle shut at
speed), guns and balloon pops have synthesised sound, which starts on the
first key press (browsers block audio before then). Sounds fade with distance
from the camera. A pop is heard after the bullet's flight time plus the sound's
travel time to the camera, allowing for the camera moving towards it.

**The dragon** (D) never stalls. The throttle sets its airspeed, from a hover at
zero up to 45 m/s. When it is slow it levels itself and holds its height: the stick
then climbs or descends (down arrow climbs, as on the aeroplane), and left/right
turns it on the spot. At speed it flies where its nose points, like arcade mode.
Space breathes fire about 40 m ahead, and the flames pop any balloon they touch.
Its wings beat faster with more throttle and hardest in a hover, and each downstroke
makes a whoosh. View 1 puts you on top of its head, looking out over the snout. R still switches the
aeroplane's flight model, and the setting applies when you swap back.

**The Cobra** (D twice) is a semi-realistic Bell AH-1W SuperCobra in olive drab. Its
rotors spin and blur while it flies and wind down after a crash, with a synthesised
blade slap and turbine whine. View 1 puts you in the gunner's front seat. The throttle
is the collective: at 50 % it hovers, more climbs and less sinks (up to about 10 m/s).
The stick tilts it, and it goes the way it leans, up to 80 m/s (155 kt) with the nose
held fully down; let go and it levels itself and coasts, pull back to flare to a stop.
In a hover left/right turns it on the spot; at speed it banks into turns. Come down
gently (under 4 m/s, slow and level) and it lands on its skids; raise the collective
to lift off. R does not apply to it. Space fires the chin gun; F fires rockets from the
stub-wing pods, left and right in turn, four a second for as long as you hold it. Each
rocket boosts for about a second on a smoke trail and bursts on a balloon, on the ground or
after about 4.5 s, popping every balloon within 10 m.

**Arcade flight** (the default) is forgiving: the aeroplane goes exactly where
the nose points, holds height at any speed, and turns cost no energy.

**Realistic flight** (press R) works out lift and drag from the angle of
attack. Hold full back stick and the wing stalls past about 15°: one wing
drops, and at low speed the aeroplane can spin. Recover with stick forward
and power. Controls feel heavy when slow and sharp when fast, hard turns bleed
speed, and the aeroplane stalls at about 41 m/s (80 kt) in level flight. The
rudder stays automatic, but a spin can overpower it. The HUD shows the mode
and a stall warning.

The round minimap at the top right turns with the aeroplane (straight ahead is
up) and covers 2.5 km. Balloons in range show as coloured dots; those further
away show as arrows on the rim pointing towards them. Below it is the nearest
balloon and its distance.

**Grumbles**, a sulky grey thundercloud with a grumpy face, is the first baddy. He
chases you at about 20 m/s: he catches a hovering Cobra,
but the aeroplane or a dragon at full tilt can leave him behind. He shows on the
minimap as a grey cloud, or a grey arrow on the rim when he is far away. Come within
350 m and he rumbles, darkens and flickers for a second and a half, then throws
a lightning zap. A zap never crashes you: it gives a small jolt and a dip in speed,
flashes the screen white and fills the minimap with static for three seconds. Fly out
of range during the rumble and he fizzles.

Each zap that lands also does damage, shown on the HUD as `Damage ■■■□□□ 3/6`. A
damaged vehicle trails smoke, thicker and darker with every zap, and handles worse:
the throttle tops out lower, the aeroplane keeps rolling to the left unless you hold
it, the Cobra wobbles and drifts sideways, and the dragon sinks and beats its wings
more slowly. The sixth zap finishes it, in slow motion for the first
moment. The aeroplane or the Cobra breaks up in a fireball, its pieces tumbling to
the ground and lying along the slope where they land, and the pilot drifts down under
an orange-and-white parachute, waving; the dragon spirals down to earth yelping, lands
with a bump and lies there with cartoon stars circling its head. The camera cuts from
the chase shot to a spectator watching from the side, and to a close-up on the ground
once the pilot or dragon is down. Then the screen fades to black and the game restarts
from the start, undamaged. Any restart (Enter, a crash or a break-up) clears the damage, and
crashing does no damage of its own.

Guns, dragon fire and rockets all hit him;
each hit shrinks him a little and makes him rain, and six hits burst him into a sunny
puff. A new Grumbles forms 1.4 km away 45 seconds later.

Each baddy in view carries a small tag just above it: `Grumbles · 4 hits` (red while he
rumbles), `Gasbag · hp 30 · has 2` in amber, and a red `missile` on each missile. Tags
fade out beyond about 1.5 km and vanish when the baddy is behind you; the minimap shows
where the others are. The scoreboard at the top of the screen,
`YOU 3   THEM 1`, counts the clouds you have burst and the times you have deflated
Captain Gasbag against the times the baddies have brought you down, for as long as the
page is open. Add `?clouds=3` (1 to 6) to the address to change how many clouds there
are, `?gasbag=off` to leave out Captain Gasbag, or `?baddy=off` to fly without any baddies.

**Captain Gasbag**, the second baddy, is a fat red-and-cream striped airship with big
cartoon eyes, a handlebar moustache and a little pirate flag, and he rustles balloons.
He first turns up about 2.5 km away and putters along at 15 m/s to the nearest free
balloon, climbing over hills on the way, hovers above it, lowers a hook and reels it up
over a few seconds. His haul dangles on lines under the gondola: you cannot pop a
captured balloon, and it does not count in `Left` or show on the minimap. His tag says
`Gasbag · hp 30 · has 2`, and the minimap shows him as a grey blimp with a red rim (a red
arrow on the rim when he is out of range). Come within 800 m and, after a 10-second grace, every 30 to 45
seconds he fires a fat, slow missile from the gondola (at most two in the air) with a thick smoke
trail, shown on the minimap as a red dot and tagged `missile` on screen; while one
is in the air the minimap's rim flashes red over a `MISSILE` warning. It flies at
35 m/s and turns only slowly, so fly away or turn hard and it misses; it fizzles out
after 24 seconds. A hit does two points of damage, like two zaps, and counts towards
THEM if it finishes you off. Guns, dragon fire and rockets shoot a missile down with
one hit. Gasbag himself takes 30 hits: a bullet or a lick of flame takes one point (a
stream counts at most ten a second) and a rocket burst six, each with a puff of grey
smoke. At zero he deflates with a rude raspberry, shrinking, wobbling and spinning as he
sinks, and every balloon he was carrying drifts back home. He comes back from the edge
of the map a minute later.

Flying into the ground or water crashes the aeroplane. It fades out and
restarts after a couple of seconds. A popped balloon reappears after 25 seconds.

## Low detail and the Raspberry Pi

Add `?quality=low` to the address for small graphics chips such as the
Raspberry Pi 5. It only draws trees within 1.5 km, uses a simpler broadleaf
tree, coarser terrain, no shadows or anti-aliasing, and renders at 0.75×
resolution: about 0.4–0.8 million triangles a frame against about 4 million.
The HUD shows the frame rate and the detail level.

To make a package for a Pi (or for email):

```sh
npm run package        # dist/balloon-patrol.tar.gz, about 10 MB
```

Each GitHub release attaches this file, and
<https://github.com/jo95017/flyingobjects/releases/latest/download/balloon-patrol.tar.gz>
always downloads the newest one. To install or update on a Pi, in a terminal in
the home folder:

```sh
wget -O balloon-patrol.tar.gz https://github.com/jo95017/flyingobjects/releases/latest/download/balloon-patrol.tar.gz
tar -xzf balloon-patrol.tar.gz && cd balloon-patrol && ./install.sh
```

The package holds the game, its assets, only the Three.js files the game imports, a
`start.sh` launcher (low detail by default, `./start.sh high` for full),
`install.sh`, the icon and `README-PI.txt`. On the Pi: `tar -xzf balloon-patrol.tar.gz`, then
`cd balloon-patrol && ./start.sh`. Nothing needs installing. To start it from
the desktop's application menu instead, run `./install.sh` once: it adds Balloon
Patrol under Games with its icon (`./install.sh remove` takes it away; run it
again after moving the folder).

Debug URL flags: `?pose=chase` or `?pose=cockpit` freezes the game at a
reference pose (with no airship), `?clean` hides the HUD, `?clouds=N` (1 to 6, default 1) sets
how many thunderclouds there are, `?gasbag=off` leaves out the airship and `?baddy=off` leaves
out all the baddies.

## Rebuilding the assets

Everything under `assets/` is generated and checked in. To regenerate it you
need Blender 5.x, plus Python 3 with numpy and Pillow:

```sh
python3 tools/terrain.py                  # heightmap, colour map, tree and house positions
npm run serve &                           # the dial baker loads src/dials.js through the server
node tools/bake-dials.mjs                 # cockpit dial and gunsight textures
blender -b -P tools/build_assets.py       # aeroplane, dragon, balloons, props, sky; target renders
```

`build_assets.py -- --no-render` skips the reference renders; `-- --dragon-only` rebuilds just
`dragon.glb` and its two reference renders. `?vehicle=dragon` starts the game on the dragon.

## Tests

```sh
npm test
```

## Layout

- `index.html`: page, HUD and import map
- `src/main.js`: render loop, input, HUD, aeroplane set-up
- `src/flight.js`: arcade and realistic flight models, automatic rudder
- `src/views.js`: the nine camera views
- `src/combat.js`: balloons, guns, tracers, hit tests, pop explosions
- `src/cloud.js`: Grumbles the thundercloud: drift, zap, jolt, hits and respawn
- `src/labels.js`: status tags drawn over the baddies on screen
- `src/airship.js`: Captain Gasbag the airship: balloon rustling, hits, deflation and respawn
- `src/missile.js`: Gasbag's slow homing missiles: trigger, steering, smoke, hits
- `src/damage.js`: lightning damage: smoke, worse handling, break-up, parachute and the dragon's fall
- `src/audio.js`: synthesised engine, gun, pop and crash sounds
- `src/minimap.js`: heading-up round minimap with target arrows
- `src/merge.js`: merges same-material meshes at load to cut draw calls
- `tools/package.mjs`, `tools/pi/`: the Pi package, its launcher, menu installer and icon (`icon.svg` is the source; `rsvg-convert -w 256 -h 256 tools/pi/icon.svg -o tools/pi/icon.png` regenerates the PNG)
- `src/world.js`: terrain, water, trees, houses, sky, sun and fog
- `src/dials.js`: instrument faces, shared with the asset baker
- `tools/`: asset generators (numpy terrain, Blender models and renders)
