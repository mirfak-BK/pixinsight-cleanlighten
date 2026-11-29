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
- a longer thin line: a defect only when it is nearly one colour.

**Noise:** dark frames are clipped at the black level and their noise has a much heavier tail than a Gaussian; measured from the median alone, the tail makes thousands of noise spikes per frame look like 5-sigma defects. The noise is therefore also measured from the 99.9th percentile of the pixel differences, and the larger value is used.

A rejected pixel of a frame simply does not take part in the maximum, so the other frames supply the value and the background texture is unchanged.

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
| Hot pixels | on, 50% | a sharp defect at the same position in 50% of up to 24 sampled frames |
| Dark frames | none | optional, see below |

**Checking:** "Also save a map of the rejected pixels" writes `_rejected.xisf`; firefly trails must not appear in it.

Output: `.xisf` / `.fits` (32-bit float) or `.tif` (16-bit).

### Dark frames

Add dark frames (same camera, exposure, ISO and temperature) to subtract them like WBPP does. Without a dark, warm pixels that are too faint to be detected in a single frame stay in the composite: on a Canon R6 Mark II test set (30 × 20 s) about 2,000 of them, against about 350 isolated points (none of them from the sensor) with the dark.

- Several darks are integrated like WBPP's master dark (average, winsorized sigma clipping 4/3, no normalization); the master dark can be saved (`_masterDark.xisf`) and given as the only dark next time. One dark file is used as the master dark as it is (for example WBPP's `masterDark_….xisf`).
- The frames are then read as raw sensor data (CFA), the dark is subtracted with an automatic pedestal (like WBPP's: at most about 0.1% of the pixels below 0), and they are demosaiced with VNG. The result matches WBPP calibration + CleanLighten.
- The frames must be camera raw files or one-channel CFA / monochrome images. The colours are those of the sensor, without white balance (as with WBPP): balance them afterwards.

### Frames preprocessed by WBPP

Frames already calibrated by WBPP can also be used: give the individual calibrated and debayered frames (`<output>/debayered/.../*_c_d.xisf`, or `*_c_anr_d.xisf` with ApranatNR) without a dark, not the integration: the integration already contains the cosmic rays of every frame, and a single image has no neighbouring frames. Keep the defect size at 3 px.

## Unattended

```text
PixInsight -n --automation-mode --force-exit -r="CleanLighten.js,--out=<file>[,--size=1|3|5][,--sigma=5][,--sharp=3][,--area=0][,--drift=3][,--hot=on|off][,--hot-frac=0.5][,--dark=<dark>]...[,--save-dark][,--map][,--lang=en|ja],<frame1>,<frame2>,..."
```

`--dark=` may be repeated (one file: master dark; several: integrated). A JSON summary is written to `<out>.json`, errors to `<out>.error.txt`. `tests/run-headless.sh <out> "<options>" [dark:<dark>...] <frames...>` does the same with paths that contain spaces.

## Limits

- Register hand-held or tracked frames first: the neighbouring-frame test for stars needs a fixed camera.
- A tiny sharp point is told from a cosmic ray only by its colour: white or bluish flashes (a strobe) are removed, and a cosmic ray hitting a red and a green photosite at once can look like a warm point and stay.
- With a single frame there are no neighbours, so every sharp small object is removed (possibly small focused stars).

## License

MIT License, see [LICENSE](LICENSE).

## Tests

```text
node --test tests/*.test.js                 # numeric code, dark helpers and texts (34 tests)
PixInsight -n --automation-mode --force-exit -r=tests/CleanLighten-E2ETest.js
                                            # whole pipeline on synthetic data, with and without darks ($TMPDIR/CleanLighten-e2e.txt)
```
