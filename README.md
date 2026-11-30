<p align="center"><img src="build/icon.png" width="160" alt="EXRcheck icon"></p>

<h1 align="center">EXRcheck</h1>

<p align="center"><b>Fast quality checks for OpenEXR images and sequences.</b><br>
Drop in a delivery. See what's broken, which frames, and what to ask for. Send the vendor a report.</p>

<p align="center"><a href="https://github.com/vfxsoup/EXRcheck/releases/latest">Download for Mac</a> · <a href="docs/MANUAL.md">Manual</a> · <a href="docs/EXRcheck-Manual.pdf">Manual (PDF)</a></p>

![EXRcheck](docs/screenshots/main.png)

## What it checks

- **Broken deliveries:** missing, empty, truncated and undecodable frames; black frames; held / duplicate frames; resolution, channel or compression changes mid-sequence.
- **Bad pixels:** NaN and Inf, negative values, alpha outside 0–1, colour brighter than alpha.
- **Colour:** the colour space the header names (read automatically), whether pixels look scene-linear or log / display-referred, an exposure histogram in stops, and a gamut plot against Rec.709, P3 and AP1.
- **Contents:** every layer, AOV and cryptomatte (with object names), compression, pixel types, data and display windows.
- **8-bit / AI-generated sources:** tiles whose values sit on the 1/255 grid, have too few levels, or show banding under grain, plus 8-bit file names and AI tool names in the header. A heatmap shows where.

Every problem comes with a short explanation, the frames affected and a suggested fix.

## Reports

- **A PDF per clip:** thumbnail, frame strip, what to fix, the analysed frame's values, histogram, gamut and layers, and every frame.
- **A summary PDF and CSV:** one row per clip with thumbnail, file name, length, status, and each issue with its frames and suggested fix.

<p align="center"><img src="docs/screenshots/summary.png" width="560" alt="Summary report"></p>

## Fast

Frames are decoded in parallel on every core, in the app itself, with no ffmpeg or OCIO needed. A quick header pass flags missing and broken frames as soon as clips are added. The 8-bit scan adds about 5%.

## Install

Download the `.dmg` from [Releases](https://github.com/vfxsoup/EXRcheck/releases/latest) and drag EXRcheck to Applications. It needs a Mac with Apple silicon and macOS 12 or newer.

The app isn't notarised, so the first time **right-click → Open**. If macOS still refuses:

```
xattr -dr com.apple.quarantine /Applications/EXRcheck.app
```

EXRcheck only **reads** your files. It never changes, moves or deletes them.

## Build from source

```
npm install
npm test          # decoder, analysis, 8-bit detection and viewer tests
npm start         # build and run
npm run dist      # make the .dmg and .zip in release/
npm run demo      # write ./demo: synthetic sequences with known problems to try it on
```

Built with Electron, React and TypeScript. The EXR decoder (all compressions, scanline and tiled, half / float / uint) is adapted from three.js's EXRLoader.

## Licence

MIT. See [LICENSE](LICENSE). Made by [Millwood Pictures](https://github.com/vfxsoup). EXRcheck is the stand-alone version of the EXR Check in Millwood Pictures' media app.
