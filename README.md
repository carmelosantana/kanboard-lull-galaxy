# LullGalaxy (Kanboard plugin)

A galaxy screensaver for [Lull](https://github.com/carmelosantana/kanboard-lull). Each run grows a spiral
galaxy from Lull's seed: its arm count (2 to 5), how tightly the arms wind and the size of its bulge all
come from the seed. Hundreds of thousands of stars turn slowly around the core, inner stars faster than
outer ones. Dark dust lanes run along the inner edge of each arm, pink and teal nebulae glow on the crests,
and a sparse far starfield shifts behind it as the camera drifts. Every minute or two the camera eases in to
a nebula, lingers, and pulls back out.

![Galaxy thumbnail](Assets/img/thumb.png)

## Entries

The plugin holds one galaxy per AI model, all built from the same brief. This page describes the first one,
**Galaxy (Opus)**. The others live in `entries/`, each as the exact file blind judges scored in Lull's eval.
Opus, GLM and Muse scored under 60, so they play in rotation only as favorites.

## Install

Install Lull first, then unzip this plugin into `plugins/LullGalaxy/`, or install both from ModMenu. Pick
any of the galaxies under Lull's settings, or rotate them all. Requires Kanboard `>=1.2.47`, PHP `>=8.4` and Lull `>=0.1.0`.

LullGalaxy has no settings, routes, tables or network requests. three.js comes from Lull, and every star,
cloud and colour is generated in the browser.

## How it moves

- **Arms that never wind up.** Every star keeps a circular orbit on a flat rotation curve, so the inner disk
  laps the outer disk. The arms are a density wave: an m-armed logarithmic spiral that turns rigidly at a
  slower pattern speed. A star brightens as its orbit carries it through a crest and fades as it leaves, the
  way young blue stars form in the arms. Hours in, the arms look the same as at the start.
- **Colour from temperature.** Each star is a blackbody of its own temperature, integrated against the CIE
  1931 observer: an orange bulge, a warm old disk, blue-white young stars.
- **All on the GPU.** Orbits run in the vertex shaders. The CPU only moves the camera.

## Quality, motion and determinism

| `quality` | Stars | Dust | Nebula puffs | Post |
|---|---|---|---|---|
| `low` | 60,000 | 6,000 | 240 | none: renders straight to the screen |
| `medium` | 180,000 | 14,000 | 480 | HDR and bloom at one scale |
| `high` | 400,000 | 28,000 | 800 | HDR and bloom at two scales |

- **Reduced motion** holds the camera still, drops the flights and slows the rotation to 6 %.
- **Determinism.** The galaxy, the camera path and the flight plan come from `ctx.seed` through named
  mulberry32 streams, so each part stays the same when another draws more numbers. Time comes only from
  `ctx.clock`. The same seed at the same clock time renders the same frame.
- **dispose()** frees every geometry, material and render target and disposes the renderer.

## Development

```bash
node --test 'LullGalaxy/Test/js/*.test.mjs'        # generator and saver (needs ../Lull for three.js)
testing/run-plugin-tests.sh LullGalaxy             # PHPUnit: registration, paths, plugin.json, spec.json
node LullGalaxy/tools/render.mjs thumb             # re-renders Assets/img/thumb.png
node LullGalaxy/tools/render.mjs frames <dir> <seed> <quality> <w> <h> <t...>
node Lull/tools/eval.mjs galaxy                    # Lull's eval harness against spec.json
```

The render tool runs headless Chromium through the harness's Playwright and serves files from disk, so it
needs no server. `HIDE=dust,bulge` hides layers while looking into a frame.

`spec.json` is the brief, rubric and frame budgets that Lull's eval harness scores the saver against.

## License

MIT. three.js (MIT) is provided by Lull and is not shipped here.
