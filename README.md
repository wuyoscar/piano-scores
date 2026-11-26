# Piano Scores

A static web page that displays piano sheet music from MusicXML files and plays it back.

- Paged score view sized to the screen; landscape shows two pages side by side.
- Tap the left or right quarter of the screen to turn pages, tap the middle to show or hide the bars. Swipes, arrow keys and Bluetooth page-turn pedals also work. Pinch or `+` / `−` changes the notation size.
- Playback with a sampled piano: notes light up as they sound, pages follow, speed is adjustable (40–150%). With the bars showing, tap a note to start from there.
- A library page lists the pieces; the last one opened is marked.
- Reopens a piece at the page you left. Keeps the screen awake (over https).
- Three paper colours (cream, green, white), always light.
- The "打开本地文件" card loads a local `.musicxml` / `.mxl` / `.mei` file without adding it to the repo.

It is a web page: open the URL in Safari on an iPad. Share → Add to Home Screen is optional and removes the address bar.

## Adding a piece

1. Put the file in `scores/`.
2. Add an entry to `scores/index.json`: `{ "title": "...", "composer": "...", "file": "name.musicxml" }`.

## Running locally

```bash
python3 -m http.server 8137
```

Then open <http://localhost:8137>. On GitHub, enable Pages for the repository root.

## Built with

[Verovio](https://www.verovio.org) (engraving, MIDI timing) and [Tone.js](https://tonejs.github.io) with the Salamander piano samples.
