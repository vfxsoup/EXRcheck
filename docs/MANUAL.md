# EXRcheck manual

EXRcheck checks OpenEXR images and sequences before you use them. Drop in a delivery and it tells you what's wrong, which frames are affected, and what to ask for. It writes PDF and CSV reports you can send back to a vendor.

It only **reads** your files. Nothing is ever changed, moved or deleted. The only files it writes are the reports you ask for.

![EXRcheck with a broken delivery open](screenshots/main.png)

---

## 1. Install

1. Download `EXRcheck-<version>-arm64.dmg` from the [Releases page](https://github.com/vfxsoup/EXRcheck/releases).
2. Open it and drag **EXRcheck** into **Applications**.
3. The first time, **right-click EXRcheck → Open**, then click **Open**. The app isn't notarised by Apple, so macOS asks once. If macOS still refuses, run this once in Terminal:

   ```
   xattr -dr com.apple.quarantine /Applications/EXRcheck.app
   ```

EXRcheck needs a Mac with Apple silicon (M1 or later) and macOS 12 or newer. It doesn't need ffmpeg, OCIO or anything else.

---

## 2. Quick start

1. **Add EXRs.** Drag folders or EXR files onto the window, or use **Add folder** / **Add files** (⌘O / ⇧⌘O). Every EXR sequence inside is found, sub-folders included. A sequence is three or more numbered frames, e.g. `shot_v001.1001.exr`.
2. **Look.** Click a clip in the list. The middle shows the frame; the right panel shows what's wrong with it.
3. **Check everything** (⌘↩). Decodes every frame of every clip. Each clip gets a status dot:

   | Dot | Meaning |
   |---|---|
   | 🔴 red | something to **fix** (broken, missing, NaN, black frames…) |
   | 🟡 amber | something to **check** (held frames, possible 8-bit source…) |
   | 🟢 green | **clean** |
   | ⚪ grey | not fully checked yet |

4. **Write reports…** (⌘R). One PDF per clip, plus a summary PDF and CSV of everything.

![The start screen](screenshots/start.png)

---

## 3. The window

### Clip list (left)

- **Filter clips…** narrows the list by name or path.
- **All / Issues** shows every clip, or only red and amber ones.
- Under each name: frame range, number of frames, resolution and any missing frames. After a check, the first problems found appear too.
- **↑ / ↓** move between clips.
- **Clear** empties the list. Your files are not touched.

### Viewer (middle)

- Shows the current frame through a display transform. Change it with the menu at the top right of the viewer:
  - **ACES 1.x · sRGB display** (default) or **Rec.709 display**: the standard ACES look for scene-linear EXRs.
  - **Plain sRGB**: linear → sRGB with no tone mapping.
  - **Raw values**: what's stored, unchanged. Useful for mattes, depth and log files.
- **NaN / Inf pixels always show bright magenta**, whatever the view.
- **Highlight problems (P)** paints problem pixels over the frame: NaN / Inf (magenta), negative (cyan) and over 1.0 (orange), each switchable.
- **Hover** to read the real float values under the cursor, at the bottom left.
- **← / →** step one frame; **⇧← / ⇧→** step ten. **Home / End** jump to the first or last frame.

### Check panel (right)

From top to bottom:

1. **Frame strip.** One block per frame, coloured by health: red must fix, amber check, blue FYI, green clean, grey not checked yet. Click or drag along it to look at any frame. **◀ issue / issue ▶** jump to the previous or next frame with a problem. **Check all frames** decodes this clip's every frame.
2. **Things to fix / check.** Every problem found, grouped by how serious it is. Each one has a short explanation, a **Fix:** line saying what to do, and the frames affected (click a number to go there).
3. **This frame.** A detailed look at the frame on screen:
   - quick verdict chips (NaN, negatives, linear or not, header colour space);
   - **File**: compression (lossy or lossless), pixel types, data and display windows, layer count;
   - **Colour space**: what the header says, how it's being read, and a guess at whether the pixels really are scene-linear;
   - **Pixel values**: min / max / mean, values over 1, negatives, NaN and Inf per channel, in full float;
   - **Exposure histogram** in stops from 18% grey;
   - **Gamut** plot (CIE xy) with how much falls outside Rec.709, P3 and AP1;
   - **Layers & mattes**: every layer, AOV and cryptomatte, with object names from the manifest (**Copy names** pastes straight into a Nuke Cryptomatte matteList).

---

## 4. What EXRcheck looks for

### Broken deliveries

| Problem | How it's found | Usual fix |
|---|---|---|
| **Missing frames** | gaps in the numbering | ask the vendor to re-send or re-render them |
| **Empty files (0 bytes)** | file size | re-copy; if still empty, re-render |
| **Suspiciously small files** | much smaller than their neighbours | re-copy and check again |
| **Broken frames** | the file won't decode | re-copy from the source; if still broken, re-render |
| **Black frames** | every pixel is zero | re-render |
| **Held / duplicate frames** | identical to the frame before | fine if it's a hold; otherwise re-render |
| **Resolution, channels or compression change mid-sequence** | header of every frame | ask for one consistent render |

### Bad pixels

| Problem | Why it matters | Usual fix |
|---|---|---|
| **NaN / Inf** | they spread through blurs, defocus and grades | re-render, or NaN-kill in comp |
| **Negative values** | a few are normal noise; lots, or strongly negative ones, mean a bad colour conversion | check the conversion |
| **Alpha outside 0–1** | a comp or render error | send back |
| **Colour brighter than alpha** | normal for fire, glows and unpremultiplied renders; a problem on a normal premultiplied CG element | check the premultiplication |

### Colour

- **Header colour space.** If the header's chromaticities name a space (ACES AP0, ACES AP1, Rec.709, P3, Rec.2020, ARRI, Sony, RED…), the clip is read that way automatically. If not, the default from **Settings** is used. If the header says one thing and the clip is being read as another, EXRcheck says so and offers a one-click fix.
- **Is it really scene-linear?** EXRs are normally scene-linear. EXRcheck looks at the values: nothing above 1.0 and a high median usually means log-encoded (ACEScct, LogC) or display-referred pixels saved in an EXR; values stopping hard at 1.0 mean clipped highlights. This is a guess from the pixels, so confirm with whoever made the files.
- **Cryptomatte in a lossy EXR.** DWA and B44 damage object IDs; ask for ZIP or PIZ.

### 8-bit and AI-generated sources

Some elements started life as an 8-bit image, such as an AI-generated PNG or a JPEG from the web, and were converted and comped into a float EXR. EXRcheck looks for the marks that leaves, in 64 × 64 pixel tiles:

- **Values on the 1/255 grid.** It undoes the likely input conversion (sRGB, gamma 2.4, gamma 2.2, the ACES sRGB / Rec.709 views, or none) and checks whether the values land exactly on 8-bit steps. Real float data lands anywhere, so this is a strong sign.
- **Too few levels.** A tile with only a few hundred distinct values per channel that fill the 8-bit steps in its range. This survives a simple grade.
- **Banding under grain.** Averaging each row and column of a tile removes grain but leaves 8-bit banding steps in smooth areas like skies.
- **The header.** Nuke can pass the source's metadata through. Names of 8-bit files (`.png`, `.jpg`, `.webp`…) or AI and upscaling tools (Midjourney, Stable Diffusion, ComfyUI, Firefly, Topaz, Content Credentials / C2PA…) are reported.

The result is **Possible 8-bit / AI-generated source**, with a map of where in the frame: **red** tiles are strong signs, **amber** weak ones. Only tiles flagged in at least a fifth of the frames are shown, so one-off chance hits don't clutter it.

![An 8-bit element found in a comp](screenshots/ai-source.png)

**What it can't do.** These checks find pixels that came from an 8-bit source. They can't tell an AI image from a stock photo or an 8-bit matte painting, so treat a hit as a question for the vendor, not proof. A per-channel grade in a wide-gamut working space followed by grain over a busy 8-bit image hides all of the pixel signs.

This check runs on every frame during a full check and adds about 5% to the time. Turn it off in **Settings** or the **Write reports** dialog if you only want speed; the middle frame of each clip is still checked.

---

## 5. Reports

**Write reports…** (⌘R) checks every clip in the list and writes, into one folder:

- **`<clip>_EXR_Check.pdf`** for each clip: a thumbnail of the middle frame, the frame strip, every problem with its fix and frames, the analysed frame's values, histogram, gamut and layers, and a table of every frame.
- **`_EXR_Check_Summary.pdf`**: one row per clip, worst first, with thumbnail, file name, length (frames, duration, frame range), status (FIX / CHECK / OK), and each issue with its frames and suggested fix. Thumbnails mark any 8-bit tiles.
- **`_EXR_Check_Summary.csv`**: the same, for spreadsheets and trackers.

By default the folder is `_EXR_Check_<date>` next to your clips (EXRcheck never looks inside folders whose names start with `_EXR_Check_`). **Change…** picks another folder. Clips you've already fully checked aren't decoded again.

**This clip as PDF** (⌘E) saves just the open clip's report.

![The reports dialog](screenshots/reports.png)

![A summary page](screenshots/summary.png)

---

## 6. Settings

Click the gear at the top right.

- **EXRs are in**: the colour space used when a file's header doesn't say (default ACEScg). A single clip can be changed in the panel under **Colour space → Viewed as**.
- **Show pixels as**: the display transform (also in the viewer).
- **Look for 8-bit / AI-generated images in every frame**: on by default.

Settings are remembered between sessions.

---

## 7. Speed

- Frames are decoded in parallel, several at a time depending on your CPU cores and memory.
- The quick check (headers and file sizes) runs as soon as clips are added, so missing, empty and truncated frames show at once.
- **Check everything** then decodes every frame. As a guide, a 1280 × 720 ZIP sequence checks at roughly 30 frames a second on an M-series Mac; 4K, multi-layer and DWA files take longer.
- Supported compressions: none, RLE, ZIPS, ZIP, PIZ, PXR24, B44, B44A, DWAA, DWAB; scanline and tiled; half, float and uint channels.

---

## 8. Try it on demo footage

The source code includes a generator for a folder of synthetic sequences with known problems. You'll need Node.js:

```
git clone https://github.com/vfxsoup/EXRcheck.git
cd EXRcheck
npm install
npm run demo
```

This writes `demo/` with four clips: one clean; one with NaN, missing, black and held frames; one with an 8-bit element comped in; and a log-encoded still.

---

## 9. Keyboard

| Key | Action |
|---|---|
| ⌘O | Add folder |
| ⇧⌘O | Add files |
| ⌘↩ | Check everything |
| ⌘R | Write reports |
| ⌘E | This clip as PDF |
| ↑ / ↓ | Previous / next clip |
| ← / → | Previous / next frame (⇧ for 10) |
| Home / End | First / last frame |
| P | Highlight problem pixels |

---

## 10. Questions

**Does EXRcheck change my files?** No. It only reads them. Reports go where you choose.

**Why is a clip read in the wrong colour space?** The header doesn't name one, so the default is used. Set the right one in the panel (**Colour space → Viewed as**) or change the default in Settings.

**It says "Looks log-encoded" but our plates are supposed to be log.** Then set the clip's colour space to ACEScct or LogC. It's a warning that the pixels don't look scene-linear, which is what EXRs normally are.

**Why didn't a held frame show up?** Frames count as held only when they're exactly identical to the frame before. A hold with fresh grain on top is a new frame.

**Where are my settings?** `~/Library/Application Support/EXRcheck/settings.json`.

---

EXRcheck is made by Millwood Pictures and released under the MIT licence. Its EXR decoder is adapted from three.js (MIT).
