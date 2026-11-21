# ADR-001: JavaScript and Three.js instead of Rust

**Date:** 2026-11-21

**Character:** concrete

## Context

The project default language is Rust. The flight simulator must run inside a
web browser at 30 fps or better.

## Decision

Write the simulator in plain JavaScript ES modules on Three.js, served as
static files with no build step. Assets (aeroplane, balloon animals, trees,
terrain heightmap) are modelled in Blender and exported as GLB / raw binary.

Forcing requirement: the product runs in a browser. Rust would have to go
through WebAssembly plus a WebGL/WebGPU engine (Bevy, three-d), adding a
toolchain and a large wasm payload for no product gain; Three.js is the
browser-native route. The engine choice within JavaScript is provisional
(Babylon.js would also work; swapping means rewriting the renderer layer).

## Consequences

- No compile step; open `index.html` through any static server.
- No Rust type checking; correctness relies on the self-check page and the
  headless harness.
