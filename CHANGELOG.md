# Changelog

## 2026-12-19 (Pi desktop icon)
- `./install.sh` puts the Balloon Patrol launcher on the desktop (the folder
  `xdg-user-dir DESKTOP` names, else `~/Desktop`), marked executable, instead of in
  the application menu, where it did not show up. It deletes the menu entry 0.1.0
  and 0.1.1 wrote; `./install.sh remove` deletes both.

## 2026-12-19 (Pi menu entry and icon)
- The Pi package has an icon (`tools/pi/icon.svg`, rendered to `icon.png`): an
  orange balloon bear and the red fighter over green hills.
- `./install.sh` in the unpacked folder adds Balloon Patrol to the desktop's
  application menu under Games, launching `start.sh` at low detail;
  `./install.sh remove` takes it away. Folders whose path holds `"`, `` ` ``,
  `$`, `\`, `%` or a line break are refused rather than written as a broken entry.

## 2026-12-18 (Wreck camera, sound and fewer baddies)
- A break-up or the dragon's fall starts in slow motion (quarter speed, easing back to
  full over about 2.5 s). The camera holds the chase shot for 1.5 game seconds, then
  cuts to a spectator 45 m to the side and 25 m below, who moves (a new cut) when what
  he watches is 120 m away, and cuts once more to a close-up on the ground 18 m away
  when it is down. The pilot faces the camera and waves (in bursts on the way down);
  his canopy collapses on the ground behind him. Five cartoon stars circle the landed
  dragon's head.
- Restarts after a break-up, the dragon's fall or a crash fade to black and back
  (0.6 s each way, 0.3 s hold). Enter still restarts at once.
- Wreck pieces at rest lie along the slope under them instead of level.
- The HUD damage bar uses filled and hollow squares; the light-shade block drew as a
  checker pattern.
- Sound: the aeroplane's engine is a V12 tuned to crank rate (1100-3000 rpm), with
  exhaust pops when the throttle is snapped shut at speed; the Cobra's rotor gets a low
  thud on each blade pass and a rumble, with its turbine whine cut to a quarter; the
  guns get a low blast and a deeper grunt.
- Captain Gasbag fires every 30-45 s (was 15-20 s), 10 s after he first can (was 5 s).
  While a missile is in the air the minimap rim flashes red over a `MISSILE` warning.
- One Grumbles by default (was three); `?clouds=N` still sets 1 to 6.

## 2026-12-18 (Status tags)
- Baddy status moves off the HUD onto the baddies themselves (`src/labels.js`): a tag above
  each cloud (`Grumbles · 4 hits`, red while it rumbles), above Captain Gasbag
  (`Gasbag · hp 30 · has 2`, amber) and on each missile. Tags fade beyond 1.5 km and hide
  when the baddy is behind the camera or off screen; `?clean` hides them. The HUD keeps
  the damage bar.

## 2026-12-18 (Captain Gasbag)
- Captain Gasbag (`src/airship.js`), the second baddy: a fat red-and-cream striped airship
  built from primitives, with big cartoon eyes, a moustache, a gondola, a spinning
  propeller, tail fins and a pirate flag (about 500 triangles on low detail). He appears
  2.5 km out, cruises at 15 m/s to the nearest free balloon over the terrain, hovers,
  lowers a hook and reels it up in 3 s; captured balloons hang under him on lines.
- `Combat.capture()` / `Combat.release()` and a `captured` flag: a captured balloon cannot
  be popped or blasted, is not counted in `Left` and leaves the minimap; a released one
  drifts home at 12 m/s.
- He has 30 hit points: bullets and flames take one (at most ten a second), a rocket burst
  six (`Combat.targets` now passes `'shot'` or `'blast'`), each with a grey smoke puff. At
  zero he deflates over 4 s with a synthesised raspberry and lets every balloon go, and
  returns from the map edge 60 s later. Deflations count towards YOU.
- His missiles (`src/missile.js`): within 800 m he fires one every 15–20 s, at most two at
  once. They fly at 35 m/s, turn at most 0.35 rad/s, trail thick smoke, fizzle after 24 s
  and can be shot down with one hit. A hit does 2 damage with a small fireball and can
  destroy the vehicle (counting towards THEM); `zap()` takes a points argument and the
  main loop's `hurt(by, points)` names the baddy in the message.
- Minimap marker (grey blimp with a red rim, turned to his heading; rim arrow when far),
  red missile dots, HUD line, quiet engine putter, missile whoosh and hiss.
- `?gasbag=off` leaves him out; `?baddy=off` leaves out every baddy; `?pose` has no airship.

## 2026-12-18 (Baddy)
- Grumbles, a sulky thundercloud with a grumpy face (`src/cloud.js`), the first baddy. He drifts
  slowly after the player and, within 250 m, rumbles and flickers for 1.6 s, then throws a
  lightning zap: a gentle jolt (small attitude shake, 15 % speed dip, never a crash), a white
  screen flash and three seconds of minimap static. Leaving range during the rumble fizzles it.
- Guns, dragon fire and rockets hit him through a new `Combat.targets` list; each hit shrinks
  him and makes him rain, six hits burst him into a sunny puff, and he re-forms 1.4 km away
  after 45 s. Grey minimap marker, HUD line, synthesised thunder rumble and zap crack.
- `?baddy=off` leaves him out. Low detail builds him from fewer triangles (under 600).
- Zaps now do damage (`src/damage.js`), shown on the HUD as `Damage ███░░░ 3/6`. Each one
  thickens a smoke trail and worsens the handling: a lower throttle ceiling, a roll pull to
  the left on the aeroplane, a wobble and sideways drift on the Cobra, a sag and a slower
  wingbeat on the dragon.
- The sixth zap (`ZAPS_TO_DESTROY`) breaks the aeroplane or the Cobra into pieces cut from
  its own model, which fly apart with its velocity, tumble and bounce to rest, with a
  fireball (and a flash on high detail). The pilot comes down under a parachute, watched by
  a spectator camera, and the game restarts at the start once he lands (30 s at most).
- The dragon instead spirals down to earth with synthesised yelps, lands with a bump and
  the game restarts. Any restart clears the damage; crashes do none.
- Three Grumbles instead of one (`?clouds=1` to `6` sets the number), and they chase harder:
  20 m/s instead of 7 (still slower than the aeroplane and a dragon at full tilt) and a zap
  range of 350 m instead of 250. The HUD counts them and gives the nearest one's hits to go.
- Scoreboard at the top of the screen: `YOU` (clouds you have burst) against `THEM` (times the
  clouds have destroyed you). It lasts for the session; restarts keep it.

## 2026-12-13 (Cobra)
- AH-1W SuperCobra model (`cobra.glb`), semi-realistic, olive drab, smooth AH-1G-style nose.
- D now cycles aeroplane → dragon → Cobra; `?vehicle=cobra` starts on it.
- Cobra rotors spin with faint blur discs and wind down after a crash; synthesised
  blade slap and turbine whine. View 1 on the Cobra is the gunner's front seat.
- Cobra flight model: throttle is the collective (50 % hovers), the stick tilts it and it
  goes the way it leans (to 80 m/s), self-levelling; turns on the spot in a hover, banks
  at speed; gentle touchdowns land on the skids. HUD shows the collective and "landed".
- Cobra weapons: Space fires the chin gun; F fires unlimited rockets from the pods in turn,
  with motor glow, smoke trails, a fireball, flash (high detail) and sounds. A burst pops
  every balloon within 10 m.
- Guns no longer bank rounds while the trigger is up: the first shot leaves on the press.
- `npm run serve` and the Pi launcher use `tools/serve.py`, which sends `Cache-Control: no-cache`,
  so a browser never runs new modules against cached old ones after an update.

## 2026-12-05 (Pi launcher)
- `start.sh` runs Chromium with its own profile, so the game starts even when
  Chromium is already open.

## 2026-11-22 (dragon model)
- Green cartoon dragon model (`dragon.glb`) with wings hinged at the shoulders.
- D swaps between the aeroplane and the dragon; the dragon's wings flap.
- Dragon flight: throttle sets airspeed down to a hover, no stall; in a hover the
  stick climbs, descends and turns on the spot.
- Dragon fire on Space: a flame stream that pops balloons within about 40 m, with
  a glow on the head (high detail) and a roaring sound. Wing-flap whooshes replace
  the engine. View 1 on the dragon sits on its head.

## 2026-11-21 (low detail, Pi package)
- `?quality=low`: trees within 1.5 km, simpler broadleaf, coarser terrain,
  no shadows or MSAA, 0.75x resolution. FPS shown in the HUD.
- Trees and houses split into 1 km cells (culled by distance and view);
  same-material meshes merged at load (about 40% fewer draw calls).
- `npm run package` builds a self-contained tarball with a Pi launcher.

## 2026-11-21 (minimap)
- Round heading-up minimap with balloon dots, rim arrows and nearest-target readout.
- Sound arrival delay allows for the camera closing on the source.
- HUD and help bar stay inside the window at any size.

## 2026-11-21 (realistic flight)
- R toggles a realistic flight model: lift and drag from angle of attack,
  stall past ~15 deg with wing drop and spin, speed-dependent controls.
  Restart moves from R to Enter.

## 2026-11-21 (later)
- Throttle on = / -, synthesised engine, gun, pop and crash sounds.
- Seven more balloon animals (giraffe, penguin, octopus, whale, lion,
  dinosaur, turtle); 22 balloons in the world, some animals repeated.
- Radiator now attached under the starboard wing, with an oil cooler
  under the port wing.

## 2026-11-21
- Browser flight simulator: arrow-key stick, automatic rudder, nine views,
  wing guns, seven cartoon-animal balloons that pop into latex shards.
- Procedural landscape (8 km mirrored terrain, fields, forest, lake, river,
  villages) and Blender-modelled aeroplane, balloons, trees and houses.
- Asset pipeline in `tools/`; reference renders drive the visual matching.

## 2026-11-21T18:44:28Z
- Project scaffold created by prepdir.
