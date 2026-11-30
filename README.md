# CleanLighten

[日本語](README.ja.md)

A PixInsight script for a **lighten (maximum) composite** without cosmic rays and hot pixels. Firefly trails, meteors and star trails are kept.

## Why

A lighten composite keeps the brightest value of every pixel, so every cosmic ray and hot pixel of every frame ends up in the result. CosmeticCorrection or temporal sigma clipping also removes firefly trails, because they too are "bright and in one frame only". CleanLighten tells them apart by **shape** and by the **neighbouring frames**:

| Object | Signature | Action |
|---|---|---|
| Cosmic ray | sharp, a few pixels, a point or thin line at half maximum, one colour (or white), nothing nearby in the previous/next frame | removed |
| Hot pixel | sharp, small, same position in most frames | removed (filled from its surroundings in the composite) |
| Firefly dot (sitting, flashing) | small, round at half maximum, or an in-focus point in a warm colour (yellow-green) | kept |
| Firefly trail, meteor | long (large area), or thin but several colours (yellow) | kept |
| Star | soft (PSF), still within a few pixels in the next frame | kept |

**Colour:** real light passes the lens and the Bayer filter as a whole, so a yellow-green firefly lights G strongly, R clearly and B least. A cosmic ray or hot pixel hits single photosites; demosaicing whitens the centre pixel of such a hit and leaks it about evenly into the two other colours, so the colour is measured over the 3×3 pixels around the peak:
- the two weaker colours nearly equal (an even leak, or white): defect;
- a point (1-2 px at half maximum): a defect unless it is clearly warm (blue the weakest colour and the second colour at least 55% of the first);
- a longer thin line: a defect when it is nearly one colour, or when blue is not its weakest colour (blue, cyan or blue-white: fireflies are warm);
- a small round blob (a bright hit over two or three photosites) is a defect only when blue or red is its strongest colour (a firefly never is), and never when it is saturated;
- a thin line longer than the maximum area (up to three times) is judged by the colour of the whole line: a cosmic-ray track crosses photosites of every colour and is white overall, a short firefly trail is yellow-green all along.

**Noise:** the noise is measured per tile of 256 × 256 pixels, so the bright parts of a twilight frame get their own level and the sharp edges of the scene (tree trunks against the sky) do not raise the threshold of the rest of the frame. Camera noise has a much heavier tail than a Gaussian (warm pixels, random telegraph noise, demosaicing), so measured from the median alone it makes thousands of noise spikes per frame look like 5-sigma defects: every tile is scaled by the frame's tail factor, measured on the tiles without scene edges at the 1-in-100,000 level.

A rejected pixel of a frame is replaced by the median of the pixels around it in the same frame, so a cosmic ray sitting on a firefly leaves no hole, and the background texture is unchanged. On a bright surface (a large out-of-focus firefly) a defect must also stand out by 30% of the surface's brightness, above its shot noise.

## Installation

Requires PixInsight 1.9.6 or later.

1. Download this repository (Code > Download ZIP) or clone it.
2. Run `CleanLighten.js` with **Script > Execute Script File...**, or add the folder in **Script > Feature Scripts...** to get **Script > Utilities > CleanLighten**.

## Usage

Run `CleanLighten.js` (Script > Execute Script File...), add the frames **in shooting order** and press Combine. The frames must come from a fixed camera (no registration is done). Raw, JPEG, TIFF, XISF and FITS are read; raw files use PixInsight's RAW preferences (normally demosaiced RGB).

| Setting | Default | Meaning |
|---|---|---|
| Defect size | 3 px | "Up to 3 pixels" for demosaiced raw, JPEG, TIFF; "1 pixel" for raw CFA / mono |
| Detection threshold | 5 sigma | lower finds fainter cosmic rays |
| Sharpness | 3 | a defect is 3x brighter than its neighbours; raise it if small faint objects are lost |
| Max defect area | 0 (auto: 8 / 20 / 40 px) | larger objects are never removed |
| Star drift | 3 px | largest star movement from one frame to the next |
| Hot pixels | on, 50% | a sharp defect at the same position in 50% of up to 24 sampled frames (not searched with dark frames: the dark and the cosmetic correction remove them) |
| Dark frames | none | optional, see below |

**Checking:** "Also save a map of the rejected pixels" writes `_rejected.xisf`; firefly trails must not appear in it.

Output: `.xisf` / `.fits` (32-bit float) or `.tif` (16-bit).

**Composite without the brightest value:** "Also save the composite without the brightest value" writes `_second` next to the result, in the same format: every pixel gets its second-brightest value instead of the maximum, so a light point that is in one frame only is not in it. If an unwanted light point is left in the composite, put this file under it as a layer in an image editor and paint it through there (a layer mask), keeping the result everywhere else.

### Dark frames

Add dark frames (same camera, exposure, ISO and temperature) to subtract them like WBPP does. Without a dark, warm pixels that are too faint to be detected in a single frame stay in the composite: on a Canon R6 Mark II test set (30 × 20 s) about 2,000 of them, against about 350 isolated points (none of them from the sensor) with the dark.

- Several darks are integrated like WBPP's master dark (average, winsorized sigma clipping 4/3, no normalization); the master dark can be saved (`_masterDark.xisf`) and given as the only dark next time. One dark file is used as the master dark as it is (for example WBPP's `masterDark_….xisf`).
- The frames are then read as raw sensor data (CFA), the dark is subtracted with an automatic pedestal (like WBPP's: at most about 0.1% of the pixels below 0), and they are demosaiced with VNG. The result matches WBPP calibration + CleanLighten.
- A hot pixel that is a little hotter in a frame than in the dark (a warmer sensor) is not removed by the dark, and since it is in every following frame too, the neighbouring-frame test would keep it. Like WBPP's cosmetic correction (10 sigma), such a photosite is replaced by the median of its same-colour neighbours, but only when the adjacent photosites of the other colours stay dark: real light always reaches them too, so an in-focus firefly point is never touched. The opposite case, a hot pixel of the dark that is cooler in a frame, is over-subtracted and would leave a black hole in a firefly; such isolated dark photosites are filled the same way.
- The frames must be camera raw files or one-channel CFA / monochrome images. The colours are those of the sensor, without white balance (as with WBPP): balance them afterwards.

### Frames preprocessed by WBPP

Frames already calibrated by WBPP can also be used: give the individual calibrated and debayered frames (`<output>/debayered/.../*_c_d.xisf`, or `*_c_anr_d.xisf` with ApranatNR) without a dark, not the integration: the integration already contains the cosmic rays of every frame, and a single image has no neighbouring frames. Keep the defect size at 3 px.

## Unattended

```text
PixInsight -n --automation-mode --force-exit -r="CleanLighten.js,--out=<file>[,--size=1|3|5][,--sigma=5][,--sharp=3][,--area=0][,--drift=3][,--hot=on|off][,--hot-frac=0.5][,--dark=<dark>]...[,--save-dark][,--second][,--map][,--lang=en|ja],<frame1>,<frame2>,..."
```

`--dark=` may be repeated (one file: master dark; several: integrated). `--second` also writes the composite without the brightest value. A JSON summary is written to `<out>.json`, errors to `<out>.error.txt`. `tests/run-headless.sh <out> "<options>" [dark:<dark>...] <frames...>` does the same with paths that contain spaces.

## Limits

- Register hand-held or tracked frames first: the neighbouring-frame test for stars needs a fixed camera.
- A tiny sharp point is told from a cosmic ray only by its colour: white or bluish flashes (a strobe) are removed, and a cosmic ray hitting a red and a green photosite at once can look like a warm point and stay.
- With a single frame there are no neighbours, so every sharp small object is removed (possibly small focused stars).
- A short, thin, white streak (up to three times the maximum area) is removed as a cosmic-ray track, even if it is a faint meteor or a satellite glint.

## License

MIT License, see [LICENSE](LICENSE).

## Tests

```text
node --test tests/*.test.js                 # numeric code, calibration, composite and texts (57 tests)
PixInsight -n --automation-mode --force-exit -r=tests/CleanLighten-E2ETest.js
                                            # whole pipeline on synthetic data, with and without darks ($TMPDIR/CleanLighten-e2e.txt)
```
