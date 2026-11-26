# Piano Scores

A static web page that displays piano sheet music from MusicXML files and plays it back.

**Open it: <https://wuyoscar.github.io/piano-scores/>**

- Paged score view sized to the screen; landscape shows two pages side by side.
- Tap the left or right quarter of the screen to turn pages, tap the middle to show or hide the bars. Swipes, arrow keys and Bluetooth page-turn pedals also work. Pinch or `+` / `−` changes the notation size.
- Playback with a sampled piano: notes light up as they sound, pages follow, speed is adjustable (40–150%). With the bars showing, tap a note to start from there.
- A library page lists the pieces; the last one opened is marked.
- Reopens a piece at the page you left. Keeps the screen awake (over https).
- Three paper colours (cream, green, white), always light.
- Two modes: 试听 plays the piano sound; 跟弹 is silent, counts in at the tempo, then moves the highlight and turns pages for playing along.
- Practice options (the `···` button): right hand or left hand only, a metronome, and an A–B loop over any passage.
- Search appears on the library page once there are seven or more pieces.

It is a web page: open the URL in Safari on an iPad. Share → Add to Home Screen is optional and removes the address bar.

## Adding a piece

Put a `.mxl`, `.musicxml` or `.mei` file in `scores/` and push (or use "Add file → Upload files" on GitHub). It appears in the library about a minute later.

- Name the file `Composer - Title.mxl` and the library shows both.
- To set the title yourself or control the order, add an entry to `scores/index.json`: `{ "title": "...", "composer": "...", "file": "name.mxl" }`. Listed pieces come first.

MuseScore exports MusicXML from File → Export.

## Scores

| Piece | File | Source |
|---|---|---|
| J. S. Bach, Prelude in C major BWV 846 | `bach-prelude-c-bwv846.musicxml` | Encoded for this repo |
| C. Petzold, Minuet in G BWV Anh. 114 | `petzold-minuet-g.mxl` | [musetrainer/library](https://github.com/musetrainer/library), file marked "Public Domain" |
| F. Chopin, Prelude Op. 28 No. 4 | `chopin-prelude-op28-no4.mxl` | musetrainer/library, file marked "Public Domain" |
| S. Joplin, The Entertainer (1902) | `joplin-the-entertainer.mxl` | musetrainer/library, file marked "Public Domain" |

Only add works that are in the public domain, from files whose own rights line says so.

## Running locally

```bash
python3 -m http.server 8137
```

Then open <http://localhost:8137>. On GitHub, enable Pages for the repository root.

## Built with

[Verovio](https://www.verovio.org) (engraving, MIDI timing) and [Tone.js](https://tonejs.github.io) with the Salamander piano samples.
