# Drag-free selection demo

One self-contained HTML file that runs hover select, scroll to extend
and hat mode in any current browser, with no install and no server. It
is for trying the features, and showing them to someone, without a
build of the app.

The page is a minimal editor made from the app's real modules: the
schema, the mouse-selection plugin, the two modes' plugins and
controllers, and the real underline, emphasis and highlight commands.
Nothing about the features is reimplemented for the demo.

## Build

```
node demos/drag-free/build.mjs
```

writes `demos/drag-free/dist/CardMirror drag-free demos.html` (about
3.6 MB; pass a path to write somewhere else). Open the file by
double-clicking it.

## What is in it

- Three tabs, one per feature (the wheel's tab also covers phrase
  steps and moving the end of a span after formatting it). Each has a
  list of tasks that tick
  themselves off as you do them, and a **Watch it** button per task
  that plays it with a ghost pointer and synthetic key presses, fed to
  the same listeners real input reaches.
- The mode's real key display at the bottom of the text.
- A meter in the corner: frames per second and the longest frame in
  the last half second, as the page is drawing right now.

## How it differs from the app

- Hover select is on the home-row keys (A S D F), as in the app. The
  app can also put them on F8 to F11; a browser keeps some function
  keys for itself (F5 reloads, F11 is full screen), and the page says
  so if you switch.
- Emphasis is always drawn as bold in a box, so it is easy to tell
  from underline. In the app that is one of the emphasis styles.
- A row of switches under the tasks turns on the options that are off
  by default in the app (rest to apply, the steadier outline, the
  tally).
- Fonts are the system's, not the app's bundled ones, and nothing is
  saved.
