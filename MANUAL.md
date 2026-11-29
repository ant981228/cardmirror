# CardMirror User Manual

CardMirror is an editor for competitive debate evidence. It reads and
writes the same Microsoft Word `.docx` files as
[Verbatim](https://paperlessdebate.com) — same Pocket / Hat / Block / Tag
structure, same F-key shortcuts, same send-to-speech workflow — but it's
a standalone app, so you don't need Word, macros, or an add-in. It runs
on Windows and macOS, and in any modern browser.

This manual covers the whole editor. If you already know Verbatim, most
of it will feel familiar; skip to **[New in CardMirror](#new-in-cardmirror)**
for the parts that aren't.

This is the manual for the
[`BlueCheeseburger/cardmirror`](https://github.com/BlueCheeseburger/cardmirror)
fork of CardMirror. Features this fork adds on top of the upstream project
are marked **(fork)** in [New in CardMirror](#new-in-cardmirror) and where
they're described.

> Throughout this manual, **Mod** means the platform's main modifier key:
> **Ctrl** on Windows and Linux, **⌘ Cmd** on macOS. Every keyboard
> shortcut shown is the default — all of them are rebindable in
> **Settings → Keyboard shortcuts**.

---

## Contents

1. [Getting started](#1-getting-started)
2. [Organizing your files](#2-organizing-your-files)
3. [Cutting and formatting cards](#3-cutting-and-formatting-cards)
4. [Editing structure](#4-editing-structure)
5. [Finding things](#5-finding-things)
6. [Quick Cards](#6-quick-cards)
7. [The multi-doc workspace](#7-the-multi-doc-workspace)
8. [Reading and delivering a speech](#8-reading-and-delivering-a-speech)
9. [Collaboration](#9-collaboration)
10. [Live views and linked copies](#10-live-views-and-linked-copies)
11. [Comments and notes](#11-comments-and-notes)
12. [Learn: spaced-repetition flashcards](#12-learn-spaced-repetition-flashcards)
13. [AI features](#13-ai-features)
14. [Send to Verbatim Flow](#14-send-to-verbatim-flow)
15. [Voice control](#15-voice-control)
16. [Saving and file formats](#16-saving-and-file-formats)
17. [Settings reference](#17-settings-reference)
18. [Appearance and accessibility](#18-appearance-and-accessibility)
19. [Keyboard shortcuts](#19-keyboard-shortcuts)
20. [Plugins (experimental)](#20-plugins-experimental)
21. [Glossary](#21-glossary)

## 1. Getting started

### Installing CardMirror

Download the desktop app for Windows, macOS or Linux (AppImage, or `.pacman` for Arch) from this fork's
[Releases page](https://github.com/BlueCheeseburger/cardmirror/releases).
This fork doesn't publish CardMirror Lite builds. Full install
instructions — including the one-time "unsigned app" prompts on Windows and
macOS — are in the project README.

Save often and keep a copy of anything critical in a second format —
no editor is bug-free, and your own backups are the last line of
defense.

### Desktop and the browser build

This fork ships the **desktop app**, which is what you should use: fully
offline, reads and writes files directly on your disk, supports autosave and
crash recovery, and can search your file library.

The same editor also runs in a browser when you [run it from
source](https://github.com/BlueCheeseburger/cardmirror#5-run-the-web-edition)
(`npm run dev`), which is how this fork is tested. That build isn't published,
and a few things only work in the desktop app: the background
**[file-library search](#the-search-everything-palette-mod-shift-space)**,
**folder-wide** bulk operations (a browser runs Clean / Convert one file at a
time instead), **[Send to Verbatim Flow](#14-send-to-verbatim-flow)**, and
**[voice control](#15-voice-control)**. Saving in place needs a Chromium
browser; in **Firefox and Safari** **[Save](#saving)** downloads a copy instead.

Features that work in only one of the two are marked **(desktop only)** or
**(web only)** throughout.

### CardMirror Lite

**CardMirror Lite** is a separate build, made for school-managed devices
whose IT policies restrict AI tools or network access. It's the same
editor — same files, same shortcuts, same formatting engine — with the
network-dependent features removed from the build entirely: no AI
features, no card sharing or co-editing, no account linking, no
plugins, and no update checks. The desktop
version ("CardMirror Lite" installers on the upstream project's releases
page — this fork doesn't build Lite) blocks
network requests at the application level and installs alongside a
standard copy without touching it.

Everything in this manual applies to Lite **except** the sections on
AI features, collaboration, plugins, and updates. Documents move
freely between Lite and the standard edition — if your school uses
Lite and your home machine runs the full app, they read and write the
same files. Desktop Lite doesn't update itself; install a newer Lite
build from the releases page when you want one.

### First launch and the welcome guide

On a fresh install, CardMirror starts with a **guided UI tour**: a
step-by-step spotlight over the interface — the editor, the style
clusters, the outline, read mode, the timer, and a hands-on stop at the
command bar. Step with the on-screen buttons or **← →**, skip with
**Esc**, and rerun it whenever you like with the **Take the UI Tour**
command (command bar).

The first time you open CardMirror — and every time you press **New
Document** — you also get an interactive welcome guide built out of real
Pockets, Hats, cards, and analytics. It's a live document: type in it,
press the shortcuts, and try things as you read. When you're done, turn
it off in **Settings → Files → "Onboarding doc for new documents"** and
new documents will open blank instead.

### A two-minute tour of the ribbon

The ribbon across the top is grouped into panels, left to right:

- **File** — open, new, save, and the autosave toggle.
- **Structural styles** — Pocket, Hat, Block, Tag, Analytic, Undertag.
  Each style button, and Cite / Underline / Emphasis / Clear, shows its
  F-key in a small badge in its corner **(fork)**.
- **Cite / Underline / Emphasis / Clear** — the inline marks.
- **Colors** — highlight, background, and font color, each a split button
  with a swatch picker.
- **Format** — tables, image insert, super/subscript, strikethrough,
  font size.
- **Doc / Card** menus — bulk operations on the document or a card.
- **View** — read mode, the navigation pane, and the comments column.
- **Three-pane toggle** **(fork)** — turns the
  [multi-doc workspace](#7-the-multi-doc-workspace) on or off for this
  window only.
- **Comments cluster** — add a comment, a note, or a flashcard (and Ask
  AI, if AI is on).
- **Right side** — the keyboard-shortcut reference (📖), settings (⚙),
  and Home (🏠).

Toggle buttons light up to show the current state — including the **style
buttons**, which highlight to show what styles the text at your cursor
already carries (Cite / Underline / Emphasis, and Pocket / Hat / Block /
Tag / Analytic / Undertag).

The **status bar** at the bottom shows the word count and read-time
estimate (click it for details), the zoom controls, and — when there
is something to report — the [notice chip](#the-notice-chip).

**Right-click anywhere on the ribbon** to [name the window](#naming-windows-and-renaming-documents)
**(fork, desktop only)**.

<a id="new-in-cardmirror"></a>
### New in CardMirror

If you're coming from stock Verbatim, these are the new features. Each is
covered in full in the section linked. Entries marked **(fork)** are this
fork's own additions; upstream CardMirror doesn't have them.

- **[Built-in Analytic and Undertag styles](#cards-analytics-and-undertags)**
  — both ship as first-class structural styles with their own shortcuts and
  structure-aware handling (read mode, send-to-speech, Extract Undertag).
  Verbatim doesn't ship them; you'd have to roll your own Word styles, which
  it wouldn't treat as structure.
- **[Highlight and background color as independent tracks](#colors-highlight-background-and-font-color)**
  — highlight and background color (or shading) are separate, coexisting
  colors, each with its own apply / standardize / convert functions that
  leave the other untouched.
- **[Acronym variants](#colors-highlight-background-and-font-color)** —
  emphasize or highlight just the source letters of an acronym (the **U**
  and **S** in United States) in one keystroke.
- **[Shrink protections and Condense with warning](#shrink-mod-8)** —
  Shrink can keep omission notes, warning markers, and your own custom
  strings at normal size while everything else shrinks.
- **[Repair paragraph integrity](#repair-paragraph-integrity)** —
  rebuild a card's paragraph breaks one at a time when a PDF or a paste
  collapsed them into a single run.
- **[Create Reference](#citations)** — copy a formatted reference for the
  current document to the clipboard, built in.
- **[Extract Undertag](#document-and-card-cleanup)** — pull a phrase out of
  a card into a new undertag beneath the tag, leaving the original in place.
- **[Editing at card boundaries](#editing-at-card-boundaries)** — deliberate
  behavior for what backspace, delete, and merging do at the edges of a
  card, tag, or analytic, so the structure stays intact.
- **[Structure-aware Find](#5-finding-things)** — find results group by
  structural type by default (with a flag to order by position instead).
- **[A command palette](#5-finding-things)** that searches your files,
  your Quick Cards, the dropzone, and your settings from one box.
- **[Cross-window Quick Cards](#6-quick-cards)** — a tagged snippet
  library with a search palette, available from any window.
- **[Drag-to-reorder everywhere](#4-editing-structure)** — pick up a card
  or a whole heading and drop it, in the outline or on the page, with
  drop targets that refuse invalid moves.
- **[A real multi-doc workspace](#7-the-multi-doc-workspace)** — three
  editable panes side by side, each with its own outline and history, and
  drag-copy between them.
- **[Independent three-pane windows](#multiple-workspaces)** **(fork)** —
  each window keeps its own layout and documents. Drag a pane's title chip
  to move its document to another slot or, on the desktop app, to another or
  a new window, unsaved edits and all.
- **[Window names and in-app renaming](#naming-windows-and-renaming-documents)**
  **(fork)** — name a window so you can tell windows apart, and rename a
  document's file by double-clicking its name.
- **[Per-pane cloud-sync status](#files-in-dropbox-and-other-shared-folders)**
  **(fork)** — each pane shows its own Dropbox / OneDrive / Google Drive /
  iCloud status.
- **[Live views and linked copies](#10-live-views-and-linked-copies)** — show a
  section in more than one place: a read-only **live view** that always tracks
  its source, or an editable **linked copy** you refresh — from this document or
  another file.
- **[Read mode that locks the keyboard](#8-reading-and-delivering-a-speech)**
  — a non-destructive way to read at the podium that stray keystrokes
  can't edit, with a reading-position marker for stopping mid-card.
- **[Read-time word counts](#read-time-estimates)** — the status bar shows
  how long the visible (or selected) text takes to read, per reader, not
  just a raw word count.
- **[Lay-speaking read times](#read-time-estimates)** **(fork)** — give
  a reader a second, slower rate for lay judges and flip every readout
  between flow and lay time by clicking the read times in the bottom bar.
- **[Auto-scroll](#auto-scroll)** **(fork)** — a hands-free teleprompter
  that scrolls the document at your actual reading pace, slowing for dense
  highlighted text and speeding through everything else.
- **[Send-to-speech with a dropzone](#send-to-speech-and-the-dropzone)** —
  send cards and headings into a speech doc, with a holding shelf for
  staging evidence before you place it.
- **[Collaboration](#9-collaboration)** — send cards to other people's
  machines, or co-edit a document in real time; end-to-end encrypted.
  *(Desktop only.)*
- **[Spaced-repetition flashcards](#12-learn-spaced-repetition-flashcards)**
  — study your own evidence; cards live on your machine and never travel
  with a shared file.
- **[Private notes](#11-comments-and-notes)** — a personal annotation that,
  like flashcards, stays out of the file you share unless you opt in.
- **[AI features](#13-ai-features)** — format a cite, repair OCR/PDF
  extraction errors, ask a question about a selection, or generate alt text
  and tables from an image. This fork adds **[Google Gemini](#setup-google-gemini)**
  as a third provider **(fork)**.
- **[Compare documents](#comparing-two-documents)** **(fork)** — a
  side-by-side, code-diff-style comparison of two files' text.
- **[Save As modes and remembered folders](#save-as)** **(fork)** — pick
  what to save and where, then save once; save straight into a folder
  you've used before without the file dialog.
- **[Autosave for `.docx`](#saving)** **(fork)** — autosave covers Word
  files as well as `.cmir`, and is on by default.
- **[Translate a selection](#13-ai-features)** — to the clipboard, with a
  keyless backend that works even without AI features set up.
- **[Display customizations and accessibility](#18-appearance-and-accessibility)**
  — themes, dyslexia-friendly fonts, per-style colors, and color overrides
  that change how styles look on your screen without altering the document
  or its style definitions.

---

## 2. Organizing your files

Good structure is the foundation of everything else. As in Verbatim, you
build a file out of nested headings and cards, and the **navigation pane**
on the left gives you an outline you can fold, jump around, and reorder.

### Heading levels

CardMirror uses Verbatim's four heading levels, each on a function key:

| Level | Style | Shortcut | Use it for |
|-------|-------|----------|------------|
| 1 | **Pocket** | F4 | A top-level argument or file ("Politics DA") |
| 2 | **Hat** | F5 | A major grouping inside a pocket |
| 3 | **Block** | F6 | A set of related cards on one point |
| 4 | **Tag** | F7 | The claim line on a single card |

Put the cursor in a paragraph and press the key to convert it. As in
Verbatim, let the content dictate the structure — a short file might use
only Blocks and Tags. CardMirror is happy with files that skip levels or
start partway down; you don't have to start with a Pocket.

A single document can hold several "files" in a row, separated by blank
top-level headings — the same convention Verbatim uses for, say, a DA
shipped with its companion CP.

### Cards, analytics, and undertags

- A **card** is a Tag plus the evidence beneath it: the cite and the
  body text. Tag (F7) creates a card.
- An **analytic** (**Mod-F7**) is standalone analysis — a claim with no
  card behind it. It behaves like a card structurally: the lines beneath
  it belong to it.
- An **undertag** (**Mod-F8**) is a short annotation on a tag — a
  qualifier or sub-claim.

Loose, unstyled paragraphs can sit outside of a card, but will be absorbed
into the card if they are directly beneath a tag.

### The navigation pane

Toggle it from the **Nav Pane** button in the ribbon's View group. It
mirrors Word's Navigation Pane, but does more:

- **Jump** — click any entry to scroll to it.
- **Fold** — double-click an entry to collapse or expand its subtree
  (this only changes the outline view, not the document).
- **Level filter** — the **1 · 2 · 3 · 4** buttons at the top set how
  deep the outline shows. Click **2** to see only Pockets and Hats; **4**
  to see everything down through Tags. This is a per-document view
  change; what depth a **newly opened** document starts at is the
  **Default navigation depth** setting (Settings → General), Block by
  default. Clicking the already-active level re-collapses any manual
  expansions. Changing depth keeps the section your cursor is in at the
  top of the outline (turn off **Navigation pane follows the cursor**
  in Settings → General to return to the top of the document instead).
  To change depth from the keyboard, bind the **Navigation Pane: Show
  Level 1** … **Show Levels 1–4** commands in Settings → Keyboard
  shortcuts (unbound by default); they act on the focused document's
  pane, exactly like the buttons.
- **Search** — click the magnifier at the top of the pane to open the
  search bar under the level buttons. As you type, headings that
  contain the search are highlighted right in the outline — even ones
  hidden by the level filter or a collapsed section. Options, which
  CardMirror remembers:
  - **Level** — search **Pocket**, **Hat**, **Block** or **Tag**
    headings only, or **All** (the default).
  - **Hide non-matches** (on by default) — the outline shrinks to the
    matches plus the headings above them, so you can still click
    through the skeleton. Off, the full outline stays and the matches
    are just highlighted.
  - **Search content** — a heading also matches when the text under it
    contains the search (marked with a dot). The match goes to the
    heading of the chosen level that contains that text, so with
    **Block** selected, a hit inside a card lights up its Block.

  While results are showing, the outline is for finding and collecting,
  not for rearranging. Click a row to jump to it; Cmd/Ctrl-click and
  Shift-click select several (Shift-click spans only the rows you can
  see); the arrows fold sections; right-click offers **Select** and
  **Copy**. You can drag results to the dropzone or the Send pill, but
  not to a new place in the outline or the document: clear the search to
  move, cut or delete headings.

  The Up/Down arrows step through the matches and scroll the document
  without leaving the search box; Enter jumps. Esc, the ×, or the
  magnifier closes the search and brings the full outline back, keeping
  the result you were on where it was in the pane. Case and curly vs.
  straight quotes don't matter.
- **Multi-select** — Mod-click adds an entry to the selection,
  Shift-click selects a contiguous range.
- **Reorder** — drag an entry (or a multi-selection) up or down. It
  carries the whole heading and its contents and drops it wherever the
  structure allows. Hold **Ctrl** (or **Alt** on macOS) while dragging to
  **copy** instead of move.
- **Right-click menu** — right-click an entry for **Cut / Copy /
  Delete**, each acting on the heading *and everything under it*, plus
  quick access to the level filter. **Cut** copies the
  section to the clipboard and removes it in one step, ready to paste
  elsewhere (Ctrl-Z restores; the removal only happens once the copy
  has safely landed on the clipboard). Delete and Cut are both
  undoable like any edit. Right-clicking an entry that's part of a
  **multi-selection** runs the action on *every* selected heading —
  Cut and Copy stitch a scattered selection together in document
  order, so it pastes as if the sections had been dragged next to
  each other first, and a multi-Delete is a single undo step.
  (To drop a [live view or linked copy](#10-live-views-and-linked-copies)
  of a heading, use the commands in the Search palette or the ribbon; the
  right-click menu no longer has them.)
  **(Fork)** A **Card ▸** row opens (on hover) a side menu with what the
  toolbar's Card menu has — Condense, Excerpt, Export, Highlighting and Shrink —
  acting on the card under the right-clicked heading, or on every card under a
  Pocket, Hat or Block. It is the same list as the toolbar menu, built from one
  definition. **(Fork)** Every row in the toolbar's Doc and Card menus, and in
  these side menus, shows its keyboard shortcut at the right in small text when
  it has one (it follows your changes in Settings → Keyboard shortcuts, and a
  row with no shortcut shows nothing). (**Mark Card** isn't in either menu; mark with **Mod-Alt-D** or
  Search Everything.) Unhighlight turns into
  **Rehighlight** (and back) as in the toolbar. On a **Pocket, Hat or Block**
  there is also a **Doc ▸** row with the toolbar's Doc menu — Cleanup
  (convert analytics to tags, fix formatting gaps, remove hyperlinks, link
  URLs), Highlighting (the Standardize rows), Select Similar Formatting and
  **Shrink All** (Fork) —
  but each row acts only on that heading and everything under it, not the whole
  document. A tag or analytic has no Doc row. Everything runs as one undo step
  and follows a multi-selection like Cut and Copy do.
  **Marked cards** show in the outline: a red flag before the card's name
  (hover it for the marker's text) and a red "N marked" after a Pocket, Hat or
  Block with marked cards under it.
  **Stars:** hover any Hat, Block, card or analytic (a Pocket runs to the left
  edge, so it has none) and a star appears at the row's right; click it to
  star the heading (its row turns a pale gold, and the star stays). **Starred
  Doc** in [Save As](#save-as) saves just the starred ones: a starred card
  whole, a starred Hat or Block with everything under it.
  *(Fork)* The bottom of the menu shows how long your first two readers
  take to read the heading and everything under it, one reader per line
  (all selected headings together, for a multi-selection). The times use
  the same rules as the bottom bar, and follow its flow/lay switch: if
  the bar's times are blue (lay mode), these are lay times too. They read
  *Calculating times* for a moment on a big section.

### Card numbering

CardMirror can number your cards and substructure automatically — handy for
referring to e.g. "2AC 3" while you edit or read. Numbering is **display only**: it
never changes your card text, and you can turn it off any time.

Turn it on from the **numbering** cluster in the ribbon (or search "numbering"
in the command bar). You mark which cards carry a number, mark which cards carry substructure, 
and set where numbering starts over; CardMirror computes the numbers and keeps them 
current as you reorder. The same numbers appear next to each card in the 
**navigation pane**, so the outline reads like your speech doc.

You can also number straight from the outline: **Shift-click or Ctrl/Cmd-click
several tags in the navigation pane**, then hit the number or substructure
button (or their shortcuts) — the toggle applies to every selected card at
once, and the selection stays put so you can toggle again. The **restart
toggle** works the same way: select several **blocks** in the
outline and hit restart to flip them all to "continue", so arguments
separated by blocks number consecutively straight through (press again to
restore the per-block restarts). 

A multi-selection can also be **alphabetized**: right-click one of the
selected headings and choose **Alphabetize N headings** (or bind
*Navigation Pane: Alphabetize Selected Headings* to a key). Each
selected heading moves with its whole section — a block with its cards,
a card with its body — sorted by heading text (case-insensitive, with
"Card 2" before "Card 10"), and the sorted sections land in the slots
the selection occupied: headings you didn't select stay exactly where
they were, so a scattered selection sorts in place rather than bunching
together. Slots are positional, so a selection spanning two blocks can
carry a card from one block into the other. One undo step.

While numbering is on, a block whose count **continues** from the block
above shows a small grey **↓** at the right edge of its heading. No glyph
means the default: the count restarts at that block. 

Tune how they look in **Settings → Appearance → Card numbering**: independent
formats for the number and its substructure, the separator between them (period,
dash, colon, square brackets, and more), whether the substructure is capitalized and
whether it's
bold, the number color, and how far each is indented — all display settings that
change how the numbers *look*, never the content. Numbers are exported to Word if
you save as .docx.

---

## 3. Cutting and formatting cards

### How commands choose what to act on

Like Verbatim, most formatting commands follow a priority order to decide
what to operate on:

1. **If you have text selected, the command acts on the selection.**
2. **If nothing is selected, it falls back to the smallest structure your
   cursor is in** — the enclosing card or analytic, or the heading section
   you're sitting in, whatever level that is. **Condense** (F3) and
   **Shrink** (Mod-8) work this way.

Two caveats:

- When there is no selection, some commands will act on the **whole
  document** — the bulk cleanup commands like **Standardize Highlighting**
  and **Select Similar Formatting**. **Shrink All** (Fork) in the Doc menu does
  too: it shrinks every body paragraph in the document.
- A few inline-mark commands fall back to the **word at the cursor**
  (**Underline**, **Emphasis**, **Cite**). Some **do nothing** when there's no selection
  (**Highlight**), since that's text you would normally select on purpose.

CardMirror extends this selection-awareness to more commands than
Verbatim does, but the model should feel familiar. The per-command notes
below say which fallback applies where it matters.

### The core formatting keys

| Function | Shortcut | What it does |
|----------|----------|--------------|
| **Cite** | F8 | Applies the Cite style — meant for just the author last name and date, not the whole line. With nothing selected, it applies to the word at the cursor. Skips heading text in a mixed selection. |
| **Underline** | F9 / Mod-U | Toggles underline on the selection (press again to remove, which also clears any emphasis in it). Emphasized words inside the selection stay emphasized when you underline. With **nothing selected** the two differ: **F9** underlines the word at the cursor; **Mod-U** instead turns on underline for the text you're about to type (like Mod-I for italics). |
| **Emphasis** | F10 | Applies the Emphasis style (a box, by default). Apply-only: pressing it again keeps the Emphasis. **Mod-F10** removes it from the selection (the text drops back to plain underline); Clear also removes it. **Underline** leaves emphasized words as they are, so underlining a selection that contains emphasis keeps the emphasis. |
| **Highlight** | F11 | Toggles the active highlight color. Press again to remove. |
| **Clear** | F12 | Strips direct formatting back to plain text (leaves highlighting unless **Clear (F12) also removes highlighting** is on in Settings → Editing). |
| **Bold / Italic** | Mod-B / Mod-I | Standard direct formatting. With nothing selected, toggles it for the text you're about to type; while italic typing is on, the cursor tilts to match. Tags and headings are bold by default, so **Bold inside a tag un-bolds** the selected words (press it again to restore) — and .docx files with un-bolded words in tags now show that correctly. |

Super/subscript and strikethrough live in the **Format** menu (super and
subscript: superscript has a shortcut, **Mod-Shift-=**; subscript is unbound by default, since **Mod-=** is Zoom In — give it a key in Settings → Keyboard shortcuts if you use it; **(fork)**
strikethrough is **Mod-Shift-X**).

<a id="paste-text-f2"></a>
### Paste Text (F2)

Use **F2** instead of Ctrl/Cmd-V when pasting card text from a webpage or
PDF — this strips the source's styles, which will otherwise bloat your file. 
On the desktop app F2 pastes immediately.
**(Web only:)** in a browser that grants clipboard access (Chromium) F2 pastes
immediately too, after asking permission the first time; where it won't —
including Firefox and Safari — F2 falls back to *arming* plain
paste: the status bar shows a pill, and your next Ctrl/Cmd-V pastes as
plain text.

If **Condense on paste** is on (Settings → Editing), the
pasted text is condensed as it lands.

<a id="smart-paste"></a>
### Copying into other apps

A copy from CardMirror carries its look with it. Paste into an email,
Google Docs, or Word and the tags, cites, underlining, emphasis boxes,
highlights, colors, sizes, and your body font arrive as they showed on
your screen — frozen to your Appearance settings at the moment you
copied (in light colors, even if you work in dark mode). Pasting back
into CardMirror is unaffected: the same content, marks and structure as
always, in this version or an older one. Plain-text pastes are
unchanged. The one thing that does not travel is bold that comes from
a style rather than the Bold mark — tags, cites, analytics — which
shows only where the receiving app bolds headings on its own.

### Smart paste from Word and haku.cards

A regular Ctrl/Cmd-V of content copied from Microsoft Word (including
Verbatim files) or from haku.cards is converted into real CardMirror
structure — tags, cites, headings, underlining, emphasis, highlighting,
and card numbering — instead of arriving as unformatted text. Content
with no recognizable structure pastes exactly as before, and F2 still
pastes plain. The **Smart paste conversion** toggle lives in Settings →
Editing → Paste (on by default).

Know its place: smart paste is a best-effort convenience working from
the clipboard's HTML rendition of the source, and it is deliberately
not built to handle every edge case. When fidelity matters — or when a
paste comes out wrong — **open the .docx in CardMirror and copy from
there**: the real importer reads the actual document and may do
better.

### Condense, pilcrows, and case

The F3 family collapses card text the way Verbatim's does:

| Function | Shortcut | What it does |
|----------|----------|--------------|
| **Condense** | F3 | Cleans up whitespace, and merges paragraphs only if paragraph integrity is off (see below). |
| **Condense without integrity** | Alt-F3 | Always merges into a single paragraph joined by spaces, whatever your settings. The original breaks are gone for good. |
| **Condense with pilcrows** | Mod-Alt-F3 | Always merges, but marks each original break with a small 6-pt ¶ so Uncondense can restore it. |
| **Condense with warning** | unbound | Selection only, inside one card's body text: merges it with spaces and wraps it in PARAGRAPH INTEGRITY PAUSES / RESUMES marker lines. |
| **Uncondense** | Mod-Alt-Shift-F3 | Splits the paragraph back apart at each 6-pt ¶ and removes them. It can't undo a merge joined by spaces. |
| **Toggle case** | Shift-F3 | Cycles the selection: lowercase → UPPERCASE → Title Case. |

All of them work on the selection, or on the whole card or analytic your
cursor is in when nothing is selected. All five are also in the Card menu
under Condense.

**Paragraph integrity** is a toggle (in the ribbon's doc-ops controls and
in Settings) that decides what plain Condense (F3) does. With it on (the
default), F3 keeps every paragraph separate and only cleans up the
whitespace inside each one. With it off, F3 merges the paragraphs into one
block, marking each old break with a 6-pt ¶ if **use pilcrow markers** is
on (the default) or joining them with spaces if it's off. As in Verbatim, when you cut a PDF that breaks
every line, turn integrity off for that article so you don't get a
pilcrow on every line, then turn it back on.

**Condense with warning** is for condensing part of a card honestly. It
merges the selected paragraphs, then puts a marker line before and after
them (`[PARAGRAPH INTEGRITY PAUSES]` / `[PARAGRAPH INTEGRITY RESUMES]` by
default) so a reader can see where you did it. Pick the bracket style under
Settings → Editing → *Condense with warning: marker delimiter*. It has no
default key; assign one in Settings → Keybindings.

The **Heading Mode** setting controls how a condense that spans headings
behaves — `respect` (the default; leaves headings separate, merges only
body runs), `strict` (refuses to touch a selection that includes
structure), or `demolish` (flattens everything touched).

**Paste and Destructively Condense** (desktop; unbound by default — assign a
key in Settings → Keybindings) rolls two steps into one: it pastes the
clipboard's plain text and immediately runs a destructive condense (Alt-F3)
over just what you pasted, merging its paragraphs into a single block. It's the
quick way to drop in a quote you want condensed on arrival. Desktop only, since
a browser can't read the clipboard on a keypress.

### Autocorrect: quotes, dashes, replacements, and capitalization

CardMirror ships a family of Word-style autocorrects: all fire as you type and 
every conversion is reversible with **Backspace** right after it fires. 

- **Smart quotes** (Settings → Editing → "Smart quotes") curl a straight `'` or
  `"` to the right direction as you type — opening after a space, dash, bracket,
  or the start of a line; closing (and the apostrophe) otherwise — so `don't`
  and `(he said "hi")` come out right. A digit typed right after an opening
  `‘` flips it to an apostrophe, so cite dates like `'24` and `'10-13` come
  out as `’24` and `’10-13` (the "Curl '24 as an apostrophe" toggle beside
  it, on by default; turn it off if you single-quote numbers).

- **Link URLs as you type** (Settings → Editing → "Link URLs as you type", off
  by default) turns a web address into a link the moment you type a space or
  press Enter after it — `http://`, `https://` and `www.` addresses, with
  trailing punctuation left outside the link. A plain click on a link only
  places the cursor; **Mod+click** opens it. The **Link URLs** command (Doc
  menu) does the same for what is already written — the selection, or the
  whole document — and **Remove Hyperlinks** undoes it.

- **Custom dash** (Settings → Editing → "Custom dash") turns a typed `---` into
  an en or em dash, with or without surrounding spaces (your choice), the moment
  you type the third hyphen. **(fork)** You can also convert `--` and `---`
  at the same time, each to its own dash, as Word does: with both on, `--`
  converts on the next character you type (so a third hyphen can still
  turn it into `---`'s dash).

- **Custom autocorrect** (Settings → Editing → "Custom autocorrect") is
  Word's "replace text as you type": define your own entries — `fwk` →
  `framework`, `--` → `---`, `(c)` → `©` — and they expand the moment you
  finish the sequence with a space or punctuation. Lowercase entries adapt to
  how you typed them (`Fwk` → `Framework`, `FWK` → `FRAMEWORK`). Entries
  apply everywhere, including card bodies — an expansion is something you
  asked for by name. The table warns you about clashes: adding a second
  entry for the same input is refused outright, and an entry that another
  typing aid would intercept (say `--` → `---` while Custom dash converts on
  the second hyphen) gets a ⚠ explaining why it can't fire. If
  Auto-capitalize is also on, an expansion at a sentence start in a tag or
  analytic comes out capitalized (`fwk` → `Framework`) — and one Backspace
  still restores exactly what you typed.

- **Auto-capitalize tags and analytics** (Settings → Editing) capitalizes the
  first word of each sentence — and a standalone `i` — in **tags and analytics
  only**, the moment you finish the word with a space or punctuation. Card
  bodies, cites, and everything else are quoted source text and are never
  touched. It knows not to fire after abbreviations (`etc.`, `vs.`, `pp.`),
  initials, or an ellipsis, and skips `(i)`-style enumeration markers.

- **Flip Quote Direction** (a command, unbound by default) flips every curly
  quote in your selection to its opposite direction, keeping the formatting.
  It's the manual fix for the cases smart quotes — like Word — guess wrong, such
  as a leading apostrophe in `'tis` that should curl the other way.

### Shrink (Mod-8)

**Shrink** cycles the non-underlined text in the current card or
analytic through progressively smaller sizes and back to normal, so a
card reads compactly at the podium. By default it leaves **omission
notes** — bracketed text like `[Table Omitted]` or `<Figure Omitted>` —
at full size; you can turn that protection off in Settings.

### Smart Shrink (Mod-Alt-8)

**Smart Shrink** shrinks a card's connective text in one pass, working
paragraph by paragraph: a paragraph with no underlining or emphasis at all
— the long, fully-unread stretches — drops to **5pt**, while a paragraph
that carries marks shrinks only its connective text to the standard
**8pt**. Unlike Shrink, it doesn't cycle: running it again changes nothing.
It honors the same protections as Shrink (omission markers, integrity
warnings, your custom rules), and regular **Shrink (Mod-8)** and **Regrow
(Mod-Shift-8)** still work on the result.

### Condense With Warning and Shrink

**Condense With Warning and Shrink** (a command, unbound by default) runs
Condense With Warning on the selected paragraphs, then Shrink on the result,
as one step with one undo. It's the fast way to cut the unread middle of a card
down to a single small paragraph between its pause and resume markers. The
shrink follows Shrink's settings, so with omission protection on (the default)
the markers stay full size. Press **Mod-8** again to keep cycling smaller.

### Export as New File (Card menu)

**Card ▸ Export as New File…** *(Fork)* saves just part of the document as a new
file. With the cursor in a card (or text selected across cards) it exports those
cards; from the outline's right-click **Card ▸** menu it exports the heading you
clicked with everything under it, so right-clicking a Block exports the whole
block, and with several headings selected it exports all of them, in document
order. It asks where to save, names the file after its first line, and uses the
default format for new documents (Settings → Files). The open document is not
changed. In the new file the card numbers start again from 1, live views are
written out as real cards, and comments are not carried over.

### Shrink to size (Card menu)

**Card ▸ Shrink to 4 pt** *(Fork)* shrinks a whole card to a tiny size in one
step, for the long middle of a card you will not read aloud. It merges the card's
body paragraphs into one, **removes every highlight, underline and emphasis** from
that paragraph, shrinks **all** of its text to the size you set (4 pt by
default), and puts a warning line above and one below, so a judge or an
opponent can see that paragraphs were merged and that nothing was omitted:

> `<<TEXT CONDENSED, NONE OMITTED>>`
> *(the card's text, all one plain tiny paragraph)*
> `<<PARAGRAPH BREAKS RESUME>>`

The tag and cite are left alone, and the warning lines stay full size. With the
cursor in a card it acts on that whole card; with text selected it acts on the
body paragraphs the selection reaches, in each card; and from the outline's
right-click **Card ▸** menu it acts on every card under the heading. One undo
reverts it. Running it again on a card that already has the warnings shrinks the
text again (so a changed size takes effect) without adding a second pair. The
command is also in the command bar as **Shrink to Size With Warnings** and can
be bound to a key in Settings → Keyboard shortcuts. Change the size and the two
warning lines in Settings → Editing → Formatting operations: **Shrink to size
(points)**, **Shrink to size: warning before the text** and **…after the text**
(leave both empty for no warnings at all).

### Citations

- **Cite (F8)** applies the cite character style to the author and date,
  as above.
- **Copy Previous Cite (Alt-F8)** pulls the cite from the previous card
  into the current one — handy when cutting a long article.
- **Extract Card (Alt-Shift-F8)** copies the selected body text into a
  new card directly below the one you're in, under a copy of that card's
  tag and cite — for the passage you spot mid-read that deserves a card
  of its own. The source card and your selection stay exactly as they
  were and nothing scrolls; a toast confirms. Works in analytic units
  too. The selection has to be body text inside one card; with no
  selection, or in read mode, it does nothing.
- **Copy All Cards With Matching Cite** (unbound; run it from Search
  Everything or give it a key) copies every card in the document that
  shares the cite at the cursor — in document order, numbering removed —
  so you can pull all of an author's cards into a speech at once. Put the
  cursor anywhere in a cite to match cards whose cite is the same; select
  part of a cite (the cite mark, a title, a URL, a journal) to match every
  card whose cite contains that text. A selection that runs past the cite
  uses just the part inside it. With no cite under the cursor or in the
  selection, nothing is copied.
- **Format Cite from selection** (unbound by default; **(fork)** Mod-Shift-X now toggles strikethrough) uses AI to turn a pasted
  citation or URL into a properly styled cite (see
  [AI features](#13-ai-features)).
- **Create Reference** copies the selected card text to your clipboard as
  a "for reference" excerpt: a `<<CITE FOR REFERENCE>>` heading line,
  body text reduced by 3pt, and highlights converted to a quiet grey
  background. Every step is customizable under **Settings → Editing →
  Create Reference** — skip the heading or reshape it (bracket style,
  whether the cite appears, or a fully custom label with `%Cite%` marking
  where the cite goes), keep the original text size (or change how much
  it shrinks), choose what highlights become (grey background, a
  background in the same color, kept, or removed), and the Gray-50% body
  text option.
- **(Fork) Unhighlight Card / Rehighlight Card** — in the Card menu
  (Highlighting) and the command bar. Unhighlight strips every highlight
  from the card your cursor is in (or from each card a selection touches)
  in one undo step. Afterwards the same Card-menu row reads **Rehighlight
  Card**, which puts each highlight back in its original color, even after
  you've typed elsewhere in the card, and never overwrites a highlight
  you've made since. It only works while the unhighlight is still in the
  undo history: undo it, or close and reopen the document, and there is
  nothing to restore. Background colors are left alone.
- **Lock Highlighting** converts highlighting to a light-gray background
  color in place, freeing the highlight layer so you can re-highlight from
  scratch. With nothing selected it locks the whole card your cursor is in;
  with a selection it locks just the selection. (With no selection and no
  card under the cursor it does nothing — it won't lock an entire
  pocket/hat/block.) Unlike Create Reference it edits the card directly,
  adds no heading, and does not turn the text gray — the card stays fully
  editable. (Any background color you'd already applied is left as-is.)

### Colors: highlight, background, and font color

CardMirror directly supports both **highlighting** and **background
color**. Highlighting and background color appear the same but operations
affecting one don't affect the other, allowing you to perform bulk edits on
your document that leave some things unaffected. (If you'd like to tell
them apart at a glance, **Settings → Appearance → Distinguish background
color from highlighting** adds a subtle display-only cue.) As an example, you might
want to recut an opponent's card and keep their highlighting for reference, but 
distinguish your own highlighting pass; you can do this by
turning their highlighting into background color so it isn't affected by
"standardize highlighting" in the future.

Each of the three color controls is a **split button**: the main button
applies the active color, and the small arrow opens a 16-swatch picker.
The picker remembers your last color per control; **Reset to Default
Colors** (command bar) puts the highlight and background pickers back on
the colors you set under Settings → Editing → Default colors (yellow and
light gray unless you change them). The top-left swatch
selects **no color** (No highlight / No background / Automatic) — and
"no color" is a real pen, not just a one-off eraser: it stays active
(the indicator bar under the button turns white), and the main button,
paintbrush mode, and F11 / Mod-Shift-F11 then *strip* the mark wherever you
paint, until you pick a color again.

- **Highlight with selected color (F11)** — toggles the active highlight
  on the selection. Supports all 15 Word highlight colors. With nothing
  selected, F11 arms paintbrush mode (below) instead; press F11 again or
  **Esc** to put it down.
- **Highlight with white (Mod-F11)** — paints white over the selection
  (covering any other highlight) regardless of the selected color;
  pressing it again removes it. It stays a real highlight, so it round-trips
  to Word as white highlighting.
- **Background color (Mod-Shift-F11)** — a separate background color that
  can coexist with a highlight; takes any color.
- **Emphasis + Background Color** (unbound; run it from Search
  Everything or give it a key in Settings → Keyboard shortcuts) applies
  Emphasis and the active background color in one step, with one undo.
  Applying Emphasis on its own removes background color, so pressing
  Mod-Shift-F11 and then F10 loses the background; this command does them in
  the order that keeps both. Like F10 it always applies (pressing it
  again doesn't toggle anything off), and with nothing selected it acts
  on the word at the cursor. With the "no color" background pen active,
  the text is emphasized and left with no background.
- **Font color** — applies a text color; the "Automatic" swatch removes
  it.

**Highlight underlined text only** (Settings → Editing → Highlighting, off
by default) makes every highlight and background-color paint — F11,
Mod-F11, the paintbrush, and the color pickers — land only on text that
is underlined or emphasized, so you can sweep across a whole paragraph
and have just the underlined parts light up. In a word that mixes
emphasis and plain underline, only the emphasized part is painted when your
selection includes some of the emphasis; select just the underlined rest
(the `ceutical` of an emphasized `Biopharmaceutical`) and that is painted. A
"word" here is the same thing a double-click selects — letters, digits
and apostrophes — plus `%`, `°` and currency signs, so the `%` of `40%` and
the `$` of `$180` paint with their figure; an em dash, hyphen or comma splits
words rather than joining them: in `nuclear—armed` with only `nuclear` emphasized, `armed`
keeps its own underline paint. A dash that joins two painted words with
no space is painted with them; punctuation beside a space, and the space
itself, fill in when "Bridge formatting across gaps automatically" is
on. Only card body text is filtered this way:
tags, cites, analytics, and the pocket / hat / block headings always
paint whole, since a highlight there is deliberate emphasis rather than
a reading pass. Toggling a highlight off and the "no color" pen still
clear the whole selection, and when nothing in the selection is underlined
or emphasized, F11 removes whatever highlight is there instead of doing
nothing — so a highlight sitting on plain text (from an import, or painted
with the setting off) always comes off with the same key.

**Paintbrush mode** (the way Word's highlighter works): click a main
color button with *nothing* selected to arm it (for highlight, **F11** does
the same). The cursor changes, and
every drag-select you make applies that color until you press **Esc** or
click the button again. While a colored brush is armed, hold **Alt**
(**⌃ Control** on macOS, where an ⌥ drag moves the window) to
temporarily flip it to the **no-color** pen —
the cursor's swatch shows the red-slash glyph, and each drag *strips*
the mark instead of painting. Release the key and your color is back;
the saved pen color never changes.

The **acronym variants** mark just the first letter of each word in the
selection: **Alt-F10** (emphasis) and **Alt-F11** (highlight) — for
marking the source letters of an acronym, like **U**nited **S**tates.
An underline variant (*Underline Acronym*) is keybindable, unbound by
default. And for phrases whose shorthand isn't first letters, teach
them your own under **Settings → Editing → Acronym marking**: type the
phrase, click the letters to mark — pick the w, m, and d of "weapons of
mass destruction" and all three commands mark exactly those letters,
reading "WMD" instead of the default "womd". Applies whenever the
selection is exactly that phrase (case-insensitive).

For cleanup, the Card/Doc menus include **Standardize Highlighting** (and
background) to convert every color in scope to your active one (with the
"no color" pen active, they remove every highlight or background in
scope), and converters between highlight and background.

Each standardize command also has a **(with Exception)** variant in the
Doc menu that works the same way but leaves one color of your choice
completely untouched — pick the protected colors under **Settings →
Editing → Standardize exceptions**. The menu label always shows the
current exception (e.g. "Standardize Highlighting (except Yellow)");
both exceptions default to yellow. With the "no color" pen active, the
variants strip everything *except* your exception color. Both are
keybindable (unbound by default).

**Tip:** right-click any structural-style or character-style button to
select *every* instance of that style in the document — then apply a
color to all of them at once.

### Tables and images

- **Insert Table** (Format menu) drops in a table; further menu items add
  or delete rows and columns and merge or split cells. **(Fork)** A table with
  nothing left in it goes away with **Backspace** or **Delete**: the caret in a
  table of one empty cell, or every cell of an empty table selected. A table with
  anything in it, or a blank table of several cells with just a caret, is left
  alone, so you never lose one by accident. Tables round-trip
  to Word with their borders and background colors intact.
- **Insert Image** (Format menu) inserts an image from a file; you can
  also paste one from the clipboard or *(fork)* drag image files in from
  your computer (drop several at once to add them all). An image wider
  than the page is shrunk to fit it (6.5 inches), like Google Docs.
  Right-click an image to **edit its alt text** (or have AI write it)
  and to **generate a table from the image** (see
  [AI features](#13-ai-features)). Alt text round-trips to Word.
- *(Fork)* **Click an image** for a toolbar under it, like Google Docs:
  - **25% / 50% / 75% / Original size**: scale from the picture's own
    size. The current one is highlighted.
  - **Fit width**: as wide as the page.
  - **Alt text**: describe the image for screen readers.
  - **Replace**: swap in another image at the same width.
  - **Delete**: remove it.
- *(Fork)* **Resize** with the handles around a selected image. Every
  handle keeps the image's shape, so it never stretches.
- *(Fork)* **Move** an image by dragging it to a new spot. Hold **Ctrl**
  (**Alt** on macOS) while dropping to copy it instead.

### Footnotes and endnotes

Word footnotes and endnotes survive the round trip: opening a `.docx`
keeps every note, and saving writes them back so a Word user sees them
exactly where they were. In the editor each note is a small superscript
number (footnotes count 1, 2, 3…; endnotes i, ii, iii…) — **click it to
read the note** in a popover, links included. The popover's **Edit**
button lets you correct a note as plain text (formatting inside the
note is dropped when you save an edit). Notes travel with their text:
cut, copy, and send a card and its footnotes go along.

To create a new footnote, use the **Insert Footnote** command — unbound
by default; assign a key under Settings → Keyboard. It drops a marker
at the cursor and opens the note editor right away, so the flow is:
invoke, type the note, Save. To remove one, click the marker and hit
**Delete** in the popover — or just Backspace over the marker in the
text.

### Document and card cleanup

The **Doc** and **Card** ribbon menus hold document- and card-level
operations. From the **Doc** menu: **Convert Analytics to Tags**,
**Convert Cited Analytics to Tags** (the same, but only for analytics
that actually carry a cite — bare analytics stay analytics), **Fix
Formatting Gaps**, **Link URLs**, and **Remove Hyperlinks**. **Select Similar
Formatting** selects everything that matches the cursor's styles.

**Add / Remove Hyperlink (Mod-K)** **(fork)** links or unlinks one piece of
text. With the cursor on a link, it removes the link. With text selected, it
asks for the text to show and the address to link to; leave the text as it
is and its formatting is kept. If the selection already looks like a web
address, the address field starts filled in with it. Unlike **Link URLs**,
it links any text you choose, not just addresses.

When you apply formatting to a word right next to an already-formatted word,
CardMirror automatically bridges the small gap between them so the styling reads
as continuous. Two Settings → Editing controls govern this: a toggle to turn the
automatic bridging on or off (the manual **Fix Formatting Gaps** command above is
unaffected), and a choice of which gaps it bridges — **whitespace and
punctuation** (the default) or **whitespace only**. Punctuation belongs to the
word it touches: a period you highlighted on its own survives highlighting the
word after it, and un-highlighting the word before it clears the period with
it. Bridging happens only in body
text, never inside structural lines (tags, analytics, headings, undertags) — so a
selection spanning both bridges its body paragraphs and leaves its structure
alone.

From the **Card** menu's Excerpt section, **Extract Undertag** takes your
selection inside a card and drops it as a new undertag beneath the tag
(below any existing undertags), leaving the original text in place — handy
for pulling a key phrase up into an undertag. A Settings → Editing toggle,
**"Extract Undertag: wrap in quotes"** (off by default), controls whether
the excerpt is quoted.

Verbatim's other bulk cleanup macros (AutoNumberTags,
ConvertToDefaultStyles, and the rest) aren't in CardMirror.
ReformatAllCites has an AI counterpart — see **Reformat Every Cite**
under [AI features](#13-ai-features).

### Repair paragraph integrity

When a card's body has collapsed into one run — a PDF that lost its breaks,
or text pasted as a single block — **Repair Paragraph Integrity** rebuilds
the paragraphs one break at a time. Put your cursor in the card (or select
it) and run the command; a small bar opens and a green box outlines the card
it's working on.

Type a phrase that should *begin* a paragraph. As you type, every occurrence
of it in the card's body is highlighted in green. Once you've typed enough
that exactly **one** occurrence matches, the bar flashes green and shows a
check — press **Enter** to drop a paragraph break right before that phrase.
The box clears so you can type the next paragraph's opening phrase, and so on.

Press **Ctrl-Enter** instead of Enter to break *and* mark that paragraph to be
**indented** — it gets a thick green bar in the left margin. The indent isn't applied
right away; it lands when you exit, on whatever that paragraph has become by
then. So if you later split it again, only the final paragraph (up to the next
break) is indented, not the rest of the card. Press **Esc** to apply any
pending indents and leave the workflow.

It only searches the card's body (not the tag), so you can't accidentally
break a heading. The command ships without a default shortcut — assign one in
Settings → Keybindings.

---

## 4. Editing structure

CardMirror follows Word's keyboard and mouse conventions for moving
around and selecting text, and — because it knows what a card *is* —
editing around a card's edges behaves predictably instead of letting you
create half-formed structures.

### Moving the cursor

Alongside the usual arrow keys, CardMirror has Word-style jumps. Use
**Ctrl** on Windows/Linux or **Alt/Option** on macOS — both work
everywhere:

- **Ctrl/Alt-Left / -Right** — jump to the start of the previous / next
  word, crossing into the neighboring paragraph at a line's edge.
- **Ctrl/Alt-Up / -Down** — jump by paragraph. Up lands at the start of
  the current paragraph first, then the previous one; Down goes straight
  to the next paragraph.
- **PageUp / PageDown** — jump by heading, to the previous / next
  structural marker (Pocket, Hat, Block, Tag, Analytic), skipping over
  body text — a quick way to move through a file by its outline.
- **Go to Next / Previous Pocket, Hat, Block, or Tag** — the same jump,
  but stopping only at headings of that one level (Next Tag skips
  Blocks, Analytics, and everything else). The heading lands where a
  click in the navigation pane would put it, just under the ribbon.
  These are unbound by default; assign keys in Settings → Keyboard
  shortcuts or run them from the command bar.

Hold **Shift** with any of these to **extend the selection** instead of
just moving the cursor, exactly as in Word. So **Shift-Ctrl/Alt-Right**
selects to the end of the next word, **Shift-Ctrl/Alt-Down** selects to
the end of the current paragraph (then the end of the next one, a
paragraph per press), and **Shift-PageDown** selects to the next heading.
The selection grows or shrinks from a fixed anchor as you keep going.

A keyboard paragraph selection stops at the paragraph's end, like a
triple-click: it never takes the paragraph break with it, so a Tag,
indent or other paragraph command applies only to the paragraphs you can
see selected. To grab the break as well, press **Shift-Right** from the
paragraph's end; a blue **¶** at the end of the paragraph shows the
break is inside the selection, and deleting or typing over it merges the
two paragraphs. A selection that covers whole paragraphs, however you made
it, deletes them outright: **Backspace**, **Delete** or **Cut** removes
the paragraphs rather than leaving an empty one behind. (A paragraph that
has to stay, such as a card's tag or the only paragraph in the document,
is emptied instead.)

### Selecting text with the mouse

Mouse selection mirrors Word too:

- **Double-click** selects a word; keep dragging and the selection extends
  word by word (the word you started on stays fully selected even if you
  drag back the other way).
- **Triple-click** selects the whole paragraph; dragging then extends a
  paragraph at a time.
- **Click and drag** selects by character — but once you drag past the
  first word it snaps up to selecting whole words (and back to characters
  if you drag back inside that first word), again matching Word. To
  select exactly what you drag over instead, turn off **Dragging selects
  whole words** in Settings → General.
- **Shift-click** extends the current selection to where you click, using
  whatever unit you last selected by: Shift-click after a double-click
  extends by word, after a triple-click by paragraph.
- **Ctrl/Cmd-click** adds to the selection without dropping what you
  already have, so you can select several separate stretches at once and
  then format, copy or cut them together. The same ladder applies:
  Ctrl/Cmd-click adds a word, Ctrl/Cmd-triple-click adds a whole
  paragraph, and Ctrl/Cmd-drag adds exactly what you drag over (snapped to
  whole words after a double-click, whole paragraphs after a triple-click).
  Ctrl/Cmd-click a word that is already selected to drop the stretch it
  belongs to — handy for fixing a mis-click without starting over.
  Dropping the last stretch leaves the cursor where you clicked.

### Files in Dropbox and other shared folders

A document that lives in a Dropbox, OneDrive, Google Drive or iCloud
folder shows a **cloud pill** in the bottom-right corner of the editor,
the mirror of the Send and Receive pills on the left, labelled with the
service's name. It means CardMirror is watching the file on disk, as of
the last sync. If the file changes underneath you, because a teammate
saved it on another machine, the pill turns amber and says how long
ago. Nothing pops up, so a conflict never interrupts a speech; the pill
waits until read mode and the timer pop-out are off.

The badge sits at the bottom of the document in a single window and in each
pane's footer in the [multi-doc workspace](#7-the-multi-doc-workspace), so
it's always clear which document a warning is about; a file that isn't in a
synced folder shows a computer icon instead of a service. **(fork)**
Each pane shows its own cloud status instead of one shared pill, so it's always clear which document a warning is about. While a file
is fully synced the badge is just the service's icon (Dropbox, OneDrive,
Google Drive, or iCloud); it adds a short label when the file changed on
disk or was saved as a conflicted copy. Clicking it offers the same choices
as the pill.

Saving then never destroys the other version. Your document is written
beside it as a conflicted copy, named the way Dropbox names its own
(`Aff (Anthony's conflicted copy 2026-09-06).cmir`), the window switches
to the copy, and the pill reads "Conflicted copy". The two files sit
side by side in the folder, and the copy syncs to your teammate like
any other file, so reconciling is a matter of opening both. If someone
then changes the copy under you, the pill turns amber again and a save
keeps both again, as the next numbered copy of the original.
Autosave does the same. Click the amber pill to choose instead:
**Keep their changes** loads their version from disk (discarding any
unsaved changes of yours, as the option says), **Keep my changes**
overwrites their version with yours, and **Keep both** does what a save
would. There are no second confirmations. Keeping their changes is
unavailable while you host a co-editing session; end the session
first.

**(fork)** Not sure which to pick? The amber pill's choices start with **See
what changed**, which opens [Compare documents](#comparing-two-documents) with
their version on disk on the left and your window's version (unsaved edits
included) on the right. Nothing changes; close it and the choices come back.
On a conflicted copy, the pill's choices include **Compare with the original**
the same way (the original on the left, this copy on the right). In either
comparison **Merge into new file** combines the two into a new file.

### Converting blocks

Pressing a structural key (F4–F7, Mod-F7, Mod-F8) converts the current
block:

- On a plain paragraph or heading, it changes the style in place; **Tag**
  and **Analytic** wrap the block into a new card or analytic.
- On a card's **tag**, a heading key (F4–F6) dissolves the card and lifts
  its body out; **Mod-F7** swaps the card to an analytic.
- Inside a card's **body**, a heading key splits the card at that line.
- With **several paragraphs selected**, the style applies to all of them
  at once.

Re-applying an already-applied style clears indentation **and any manual
font-size override** while keeping the style — the way to reset an
over-indented or hand-resized line back to the style's defaults. (Tags,
analytics, pockets, hats, and blocks reset the font size; undertags clear
only indentation.)

### Editing at card boundaries

When your cursor is in a tag (or analytic), a few keys behave
deliberately rather than the way they would in Word:

- **Backspace at the start of a tag** removes a blank line above it;
  otherwise it does nothing (it won't merge body text up into the
  heading).
- **Backspace on an empty line directly below a tag** deletes that blank
  line. A line *with* text is left alone, so you can't accidentally merge
  body text into the heading.
- **Delete at the end of a tag** merges with the next tag if there is
  one; otherwise nothing.
- **Enter** at the end of a tag starts a card body; in the middle of a tag
  splits the card; at the start inserts an empty card above.

Empty tags and stray blank lines clean themselves up as you delete around
them.

### Indenting

**Tab** and **Shift-Tab** indent and outdent the current block (or
selection) by one step. Indentation doesn't change a heading's outline level. 
(Inside a table, Tab moves between cells.)

### Drag-and-drop

Two ways to move things, both schema-aware (drop targets that would
create an invalid structure don't light up, and bad drops are refused):

- **From the navigation pane** — drag any heading (or multi-selection) to
  reorder; Ctrl/Alt-drag to copy.
- **From the page** — hold **Mod-Shift-Alt** and drag a card or analytic
  directly. The cursor switches to a grab cursor and the card's boundary
  highlights as you go.

In the [multi-doc workspace](#7-the-multi-doc-workspace), dragging across
panes copies the content into the other document.

### Moving cards and sections

To reorder by keyboard, put your cursor in a card or section and press
**Mod-Alt-↑** or **Mod-Alt-↓** — the **Move Container Up** / **Move Container
Down** commands. CardMirror grabs the smallest outline item enclosing your
cursor — a card or analytic unit, or a heading together with its whole section —
and slides it one spot among its same-level neighbors in the navigation pane.
Cards reorder among cards, blocks among blocks, and so on; nudging past the edge
of a section carries the item into the adjacent one. Both commands are rebindable
under Settings → Keybindings (listed with the Editing utilities).

### Spellcheck

Off by default — debate evidence (author names, jargon, citations) trips a
lot of false positives. Turn it on under **Settings → General → Editor
spellcheck**. Misspellings get a red underline. **(Fork)** The dictionary
includes about 1,100 extra debate and policy terms (empirics, neoliberalism,
kritik, securitization and so on). **Spellcheck: skip names and capitalized
words** (on by default, right below it) leaves capitalized words in the middle
of a sentence, and words with a capital inside (McKinsey), alone; the first
word of a paragraph or heading is treated the same way, but a capitalized word
after a period, question mark or exclamation mark is still checked. **Right-click** a flagged
word for spelling suggestions, **Add to Dictionary** (your personal
dictionary persists across documents and sessions), or **Ignore** (for this
session).

Leaving spellcheck on slightly degrades editor performance, so if you
notice typing or scrolling feeling less responsive on a large file, turning
it off may help.

---

## 5. Finding things

### Find and Find/Replace

- **Find (Mod-F)** opens the find bar.
- **Find and Replace (Mod-H)** adds a replace field.
- **What a selection does.** Highlight a word or phrase (within one
  paragraph, up to 200 characters) and open Find: the box is filled with
  it and the whole document is searched. Select something larger — more
  than one paragraph, a whole card, a section via **Select heading and
  contents** — and Find and Replace are limited to that selection, shown
  by the ⌖ button being on. **Alt-L** (or the ⌖ button) switches the limit
  on or off at any time.
- **Find without category grouping (Alt-F)** orders matches by position
  rather than grouping them by structural type.

### The Search Everything palette (Mod-Shift-Space)

A single floating box that searches across everything CardMirror knows
about — your Quick Cards, the dropzone, every command, every setting, and
your files — and acts on what you pick. It opens centered over the active
pane with results listed above the bar; **↑/↓** move the selection,
**Enter** activates it, and **Esc** closes. The bar is the same width in a
three-pane window as in a one-document window **(fork)**; only a narrow
window makes it narrower.

You can also open it with the **Search** button in the status bar at the
bottom of the window **(fork)**.

By default it searches **everything at once**: as you type it blends matches
from all the sources below. To narrow to one source, start your query with
its **one-letter prefix** followed by a space. With a prefix and no query,
you *browse* that whole source.

| Prefix | Searches | Enter |
|--------|----------|-------|
| *(none)* | Everything — cards, commands, settings, files by name, and the dropzone (if on) | Acts on the selected row |
| **`e`** | **Evidence** — all the cards at once: **my cards** first, then **Logos**; one more letter after it narrows it (`e q`, `e g`, `e a`) **(fork)** | Inserts the card at your cursor; the bar stays open for the next one |
| **`d`** | The **dropzone** (only when it's turned on) | Inserts the item at your cursor; the bar stays open for the next one |
| **`c`** | Ribbon **commands** — each row shows its current shortcut | Runs the command |
| **`s`** | **Settings** — both the section tabs and individual settings | Opens that tab and scrolls to the setting |
| **`f`** | Your **files** by filename *(desktop only)* | Opens the file |
| **`/`** | Your **file-search folders**, to browse *(desktop only)*; `/c` starts in the current document's folder | Steps into a folder, or opens the file |
| **`w`** | Your other open **CardMirror windows**, most recently used first *(desktop only)* | Brings that window to the front |

Searching **version** (or "about this install") shows the running app
version, and Enter jumps to the About this install section of Settings.

Results show 50 at a time. When there are more, the last row says so —
click **show more** (or just keep arrowing down past the end) to reveal
the next fifty. When a result's name or folder path is too long to fit
the row, hovering it shows the full text in a tooltip.

**Inserting evidence.** Quick-card, dropzone, and in-file results drop in
at your cursor (the same insertion the send-to-speech and Quick Card
buttons use). If your cursor is in the middle of a paragraph, the insertion
will drop at the nearest valid target. 

**Evidence (`e`, fork).** `e` and a space is the one prefix for cards. Typed
alone, the bar says **Searching all evidence** and lists the letters that can
follow it, **Add a letter to narrow your search · q my cards · g Logos · a
authors**, and nothing else (the other prefixes are not offered there). With
words after it (`e heg bad`) it searches **my cards and Logos together**: your
own cards first, the Logos cards after them when they arrive. A letter and a
space after `e` narrows it to one source: **`e q`** my cards only, **`e g`**
Logos only, **`e a`** the author search below. The old **`q `** and **`g `**
prefixes still work on their own, so nothing you have typed from habit breaks;
they are just no longer listed in the bar. The no-prefix search still leaves
Logos out, since every Logos search is a slow request over the network.

**Author search (`e a`, fork, desktop).** `e a stein` lists, in groups with
their own titles, **Cards by Stein** (cards whose cite names that author: "Stein
21", "Stein and Lee 23", "Stein et al. 23") and then **Responses to Stein**:
headings in your files that name the author *and* hold an attack word, such as
**AT: Stein**, **Stein is a hack** or **Reject Stein**, each labelled **RESPONSE
TO STEIN** with the word that matched shown beside it (**hack**, **funded**, **AT**), the
ones with the most such words first. Headings that name the author with no
attack word follow in a third group, **Headings that name Stein**. Add a year to
narrow a common name (`e a smith 19`). Enter on a response that is a **Block**,
**Hat** or **Pocket** inserts the whole thing, so `AT: Stein` brings all the
answers under it; Enter on a tag inserts just that card. The author's own cards
are never listed as responses to them, and a short name matches whole words only
("Lee" is not "Leech"). **It is wording, not understanding:** it finds the headings
that say the author's name, so a response that never names them in a heading is
not found, and card text is not searched. It reads the same index as `e q`, built
in the background from the folders under Settings → Files → File search (the first
launch after this update re-reads them once, since the index now also keeps each
card's authors and every heading). Change the attack words in **Settings → Files →
File search → Author search: attack words**.

**My cards (`e q`, fork; also `q`).** `e q` searches the cards you already own: your Quick
Cards first (badge **QUICK**), then, on desktop, the **taglines of the cards
inside the files in your file-search folders** (badge **CARD**). It is "my
cards" to set it apart from Logos, whose cards come from the web. Every
word you type has to appear in the tagline, in any order, and a card's cite
counts as a weaker match. A file card's row is its tagline with the cite
underneath and the file it came from on the right; a card that appears in
several files shows once, from the newest file, with `+N` for the others.
**Enter** inserts the whole card at your cursor (**Alt+Enter** at the end of the
document), **Tab** opens that file for searching inside it. **Right-click** any
card row (a Quick Card, a dropzone item or a file card) to read the full card
without inserting it; a file card's preview names the file it was indexed from
and, in very small text, that file's path. (`f` is only file names now; the old
`f c` prefix became `q`.)

CardMirror reads the files in your search folders in the background **as soon
as the app opens**, newest first, and remembers their taglines, so the cards are
already searchable by the time you need them. Until the first pass finishes,
results cover the files read so far and the bar shows how far along it is
("Indexing cards in your files… 1,204 of 5,311 files"). After that, only files
that changed are read again. It covers the folders and file types chosen under
Settings → Files → File search (exclusions apply), and stops at about 600,000
taglines, leaving out the oldest files, so a very large collection can't use
unlimited memory.

**Search from any screen.** The palette opens from every screen: the editor, the
home screen (use the shortcut), and
over Compare, Convert, Learn and the other full-screen tools. Where there is no
open document to insert into (the home screen, or one of those tools covering
the editor), picking a card opens it as a **new document** instead of dropping
it into a document you can't see: a new window on desktop, a slot of the current
window in three-pane mode, or the current tab in a plain browser. The card
preview's button says "Open in new document" in that case.

**Searching Logos (`e g`, fork; also `g`).** `e g` (or just `g`) and a space searches
[Logos](https://logos-debate.netlify.app), a card search engine run by
someone else. It covers cards from the round docs teams open-source on
opencaselist, for college and high school policy only. It doesn't include
openEv camp files, teams that disclose cites only, or teams that don't
disclose. Results appear shortly after you stop typing, since every search
is a request to Logos' server. Each row shows the tag, the cite, and the
division, year, school and side. **Enter** (or **Alt-Enter** for the end of
the document) downloads the full card and inserts it with its cite,
underlining, emphasis and highlighting, and **the bar stays open** with your search and results, so you can press **Enter** on the next card (**Esc** closes it). **Right-click** a result to preview
the full card first, without inserting it. The preview has **Copy to
clipboard** and **Close**, and closing it (or pressing Esc) returns you to
your results. To condense or shrink it
automatically, or to pick its highlight color, see **Cards from Logos** in
Settings → Editing. You need an internet connection, and the source isn't
available in CardMirror Lite. It isn't part of the no-prefix search, but `e` searches it along with your own cards.

**Diving into a file (`f`, desktop only).** Press **Tab** on a selected file
— or right-click any file — to dive *into* it without leaving the palette.
With the query empty you get the file's outline — indented by level and
collapsible, like the navigation pane — and as you type you search that
file's blocks, tags, cites, and analytics. **Enter** inserts the chosen
object straight into your current document; **right-click** a search hit to
see it in context — the query clears and the outline opens to that spot,
ancestors expanded. **Esc** returns you to the file
list with your search restored. Undo (**Mod-Z**) works while you're diving,
so you can take an insert back without closing the palette.

**Browsing folders (`/`, desktop only).** When you know *where* a document
lives but not what it is called, type `/` and a space: the palette lists
the folders you have set up for file search. Type there and the search
runs across all of them at once — folders at any depth whose name
matches, then documents — each result led by the folder it came from. **Enter** or **Tab** steps
into a folder, **Esc** steps back up (and closes the palette from the top
level), and the header above the results shows where you are. Only folders
that hold documents the file search can see are shown. Type after the prefix
to search the folder you are in — every document beneath it, at any depth,
plus every folder beneath it whose name matches, however deep; files and
deeper folders each show the subfolder they sit in. Files here behave exactly as they do in an `f` search: Enter opens,
Tab dives in, Alt-P pins. `/c` and a space starts in the folder of the
document you are working in instead (it needs to be inside one of your
file-search folders). Moving into or out of a folder clears what you had
typed, and only changing the prefix itself takes you somewhere else — so
after `/c` you can wander off and keep typing without being pulled back.

**Pinning and speed.** Press **Alt-P** to pin or unpin the selected file
(★). Pinned files sort to the top and stay parsed for instant search;
your pinned and recent files are warmed in the background, and the file
list refreshes itself as files change on disk: each time the palette opens,
CardMirror re-walks your file search folders a few seconds later, and
changing the folder list in Settings re-scans right away. If a document you
just saved from Word or Finder is not showing up yet, run **Refresh File
Search Index** (a command, unbound by default; find it in Search Everything
or give it a key in Settings → Keyboard) to re-walk every folder immediately.
A toast reports how many files it found, how many changed, and whether any
folder is missing on disk (a disconnected drive keeps its last listing).

**Excluding files.** The **⊘** button beside the star hides a file from
file search everywhere, after a confirmation — useful for templates,
archives, or anything that keeps outranking what you actually want.
Manage the list (folders too — an excluded folder hides its whole
subtree, except a folder you have also added to **File search folders**,
which is still searched) under **Settings → Files → File search: exclusions**. CardMirror asks before you add a search folder inside an
excluded folder, or an exclusion that contains one of your search folders, and
says what will and won't be searched. Excluding
a pinned file keeps the pin dormant; remove the exclusion and the star
comes back.

**How file results are ordered.** Matches rank by how well the query hits the
**name** — an exact name first, then a name the query *starts*, then a
word-start match (`war` → **War**ming, not Soft**war**e), then a match
anywhere in the name. You can now match on the **folder** too: `neg warming`
finds `Neg/Warming DA`, ranked below a plain name hit. Files that tie on match
quality — and the whole browse list before you've typed — fall back to your
**tie-break** setting: **Recency** (most-recently-edited first, the default)
or **Alphabetical**, under Settings → Files (or cycle it from the command
bar). Pinned files still sort above everything. Searching *inside* a file
ranks the same way, on each object's tag/heading text (or its cite),
breaking ties by document order.

**Quick Card tags.** With a quick-card result selected, **Tab** opens the
tag filter (the same active-tag filter the ribbon's Tag Picker controls),
so you can narrow cards by topic.

---

## 6. Quick Cards

Quick Cards are a personal library of reusable snippets — a stock card, a
standard overview, an analytic you paste constantly. Unlike Verbatim's
shortcut-word system, CardMirror's are tagged and searchable, and they're
available from **any window**.

- **Add** — select content and choose **Add** in the Quick Cards group
  (or run *Add Quick Card*). Give it a name and tags.
- **Search and insert** — open the palette with **Mod-Shift-Space** and
  the **`q`** prefix (or the **Search** ribbon button), filter by tag, and
  insert the match at your cursor.
- **Add from a file** — *Add Quick Card from File* (also **Add from
  file…** in Manage Quick Cards) makes a quick card that POINTS at a
  header in a file instead of holding its own copy. Pick the file in
  the palette, then the header, then name and tag it. Using the card
  inserts that header with whatever is under it in the file at that
  moment — so you keep and edit the block in an ordinary document and
  the card never needs updating. Desktop only.
  - It is never out of date. Each time you use it, CardMirror checks
    the file's last-edited time and size; if the file hasn't changed it
    uses the copy it already has, and if it has, it reads the file
    first. It reads the SAVED file, so save the document to pick up
    edits you've just made.
  - A header in a `.cmir` file is followed by its permanent id, so
    renaming it doesn't break the card. A Word file has no permanent
    ids, so CardMirror offers to add a small bookmark at the header (as
    it does for a linked copy from a Word file); if you decline, the
    card finds the header by its text.
  - If the file or the header can't be found, the last copy is inserted
    and a message says it may be out of date.
- **Manage** — the Manage button opens the library in a window laid out
  like the [Inbox](#the-inbox).
  - **Left:** a search box (matching as in Find; it looks in names,
    tags, content and notes, best match first) with a **Filter** by tag
    beside it, a sort menu, and the list. Tick several cards for a bar
    to **Export** or **Delete** them together; each row also has its
    own bin.
  - **Right:** the card's name as a heading you can edit, with **Tags**
    at its right (tick existing tags, or type to narrow the list or
    create one); then one row of buttons: **Save**, **Delete**, **Copy
    to clipboard**, **Export**, **Send to speech**, **Send to dropzone**
    and the **Read mode** eye; then the content on a real, editable
    page with the document's own styling; then a **Notes** box for your
    own notes (never inserted with the card).
  - Name, tags, content and notes are a draft until **Save**, which
    fills in when there is something to save. Leaving with unsaved
    changes asks first.
  - A card from a file shows a link mark, says which header and file it
    comes from, shows the file's current content read-only, and has an
    **Open file** button. Edit its content in the file.
  - **Active tags**, at the top, controls which quick cards appear in
    search results. It is the same setting, and the same picker, as
    pressing Tab on an empty search palette. (The **Filter** beside the
    search box only narrows the list in this window.)
  - **Import…** and **Export all** are at the top.

---

## 7. The multi-doc workspace

Verbatim shows you one document at a time. CardMirror can show up to **three
editable panes side by side**, which makes assembling a speech,
comparing files, and working on something while keeping something up for
reference against a block practical without juggling windows.

### Turning it on

Enable **Settings → General → Multi-doc workspace** and reload. With one
document open it looks like a normal editor; the layout fills in
as you open more. 

**(fork)** Or click the **three-pane** button in the ribbon. It switches
only the window you click it in, so one window can be a three-pane
workspace while another shows a single document.

### Working with slots

- Each of the three slots is independent: its own outline section, its own
  footer word count (with its own **Σ** Word Count button), and its own
  document history. Think of each slot as its own "document pile." 
- **Mod-1 / Mod-2 / Mod-3** focus a slot; **Mod-Shift-1/2/3** move the
  active document into a slot.
- **Expand** a slot to full width with **Mod-Shift-F**, and restore it
  the same way.
- **Minimize a pane:** hold **Alt** and the pane's expand button turns into a
  minimize button; click it and the pane leaves the layout so the other slots
  share its width. Its documents stay open, and a **“1 hidden”** chip appears
  in the status bar; click it to bring the pane back (hover for which one).
  **Hide Slot** (a command, unbound by default) does the same from the keyboard.
  **Reveal All Slots** brings every hidden slot back, and so do **Mod-1/2/3**
  on that slot, opening or sending a document into it, Arrange Windows, and
  anything that needs you to see one of its documents (a save prompt, or a
  file that turns out to be open there already).
  The last slot showing can't be hidden, and if you close every document
  in the slots that are showing, the hidden ones come back.
- When you have more than one document in a slot, jump between them using
  the drop-down in the document's title bar or by using **Ctrl-Tab**.
- If you set `openReplacesUntitled` to `true` in the settings file (it has no
  Settings row and is off by default), opening a file into
  a slot that's showing a blank **Untitled** document you haven't touched
  (never typed in, never saved) replaces it instead of stacking on top.
  Once you've typed anything, even if you delete it again, the Untitled
  doc stays put.
- Each slot's footer has its own **+ New** button (blank doc into that
  slot) and **+ Open file** button, so you can build up a workspace slot
  by slot.
- **(fork)** Each document's **title chip** (the strip with its filename)
  has its own **Save** and **Autosave** buttons, so it's always clear which
  document they act on. The ribbon's Save and Mod-S save the focused
  document only.
- **(fork)** **Drag a title chip onto another slot** to move that document
  there. While you drag, every pane shows its slot number and what dropping
  does: **Move here** on an empty slot, **Add to stack** (with the other
  document's name) on an occupied one: the document joins that pane's stack
  and shows there, with the pane's earlier documents behind the ▾ switcher
  (**Ctrl-Tab**). The label following the pointer says the same. If you'd
  rather the two documents trade places, turn on **Settings → General →
  Workspace → Dropping a document on an occupied pane swaps instead of
  stacking**; the labels then say **Swap places** / **Swap**. A **move tray** at the bottom of the window has a tile for each
  slot, and on the desktop app also **New window** and a tile for every other
  open three-pane window: drop the chip on a tile to send the document there,
  unsaved edits included. **Esc** cancels the drag. The drag works while a pane is expanded too: the other panes are out of sight, so drop on a tray tile, and the expanded view follows the document to the slot you drop it on. **(Fork)** Windows are listed most recently used first, and a tile carries a **Minimized** pill, and the speech doc's own name is amber with the speech mic; a window busy with Compare documents is greyed with a
  **Comparing documents** pill and can't be dropped on. When the document arrives, the other window shows **Moved … here from …** with a **Go back** button.
- **(fork)** The pane holding your speech document stays tinted amber even
  while it's the focused pane, so you can always see which one it is. In a pane's stack list (the ▾ next to the document count), the speech
  document's row has the speech mic icon, in amber, at its left (the name stays white; names show
  without .docx / .cmir), and the ▾ button itself
  turns amber whenever the speech document is somewhere in that stack, even
  with another document showing.
- **(fork)** **Drag the rows of a pane's stack list to reorder the documents.**
  There are no handles: press on a name and drag. It is deliberately stiff so
  nothing moves by accident (the pointer must travel a little first, and a row
  swaps with the next only once you've dragged most of the way past it). A plain
  click still switches document, **Esc** mid-drag puts everything back, and the
  document you were on stays showing.
- **(fork)** **Hover a title chip** and a greyed microphone appears at its left;
  click it to make that document the active speech doc (click again to clear).
  A single window has the same blue bar above its one document, with the same
  buttons minus Expand and the slot number.

### Multiple workspaces

**(fork)** Three-pane windows are independent — you can have several open
at once, each with its own layout, documents, and three slots.

**Where new and opened documents go.** Instead of guessing, CardMirror
asks:

- **File → Open** asks which slot of the current window to use, or **New
  window**.
- **New Document**, and opening a file from the OS ("Open with…" or a
  double-click), work the same way when one three-pane window is open.
  With several open, you pick the window first, then a slot in it.
- A brand-new, empty workspace skips the question: the document goes into
  Slot 1.
- A slot's own **+ New** button always puts the document in that slot.

**Closing with unsaved changes.** The prompt names the document it's about.
Closing a window with several unsaved documents shows one prompt per
document, stacked together. If a document's file has been moved or deleted,
its prompt offers **Bind new filepath…** in place of Save.

**Reopening a workspace.** When you close a three-pane window holding two
or more saved documents, the home screen's **Recent** list offers the whole
set back as one entry, next to your recently opened files.

### Naming windows and renaming documents

**(fork, desktop only)**

- **Name a window**: right-click anywhere on the ribbon and choose **Name
  This Window…**. The window's title bar then shows that name instead of
  the document's filename ("Speech Doc", "Research"). Right-click again
  for **Rename Window…** or **Clear Window Name**. The name survives
  switching the window between single and three-pane layouts.
- **Rename a document**: double-click its name in the document bar
  or a pane's title chip (shown without `.docx` / `.cmir`), type the new name, and press **Enter** (or
  click away). **Esc** cancels. This renames the real file on disk: it
  stays in the same folder and keeps its format (use Save As to change
  format), and an existing file with that name is never overwritten.

### Per-document outlines

The navigation rail stacks one outline section per open document. Each is
independent:

- **Close one outline** — click the **×** at the top of a section (or the
  outline button in that document's title bar) to hide just that
  document's outline. The document stays open; the other outlines are
  untouched. Click the title-bar outline button again to bring it back.
  When every open document's outline is closed, the rail collapses and the
  panes reclaim the space.
- **Resize** — drag the divider between two sections to give one outline
  more height and the other less; double-click the divider to even them
  back out.

### Layouts

When all three slots are full, two layouts are available (pick in
Settings → General): **Compact** shows all three side by side, and
**Wide-scroll** shows two at a comfortable width with the edge of the
third peeking — click the peek or its nav pane, or use the focus shortcuts,
to snap to it.

### A second view of the same document (New Window)

**New Window** (command palette; no default shortcut) opens another view
of the document you are in. In the three-pane workspace it opens in a
pane you pick; in single-pane on desktop it opens a second window.
Both views show the same document: type in either and the other
follows, with each view keeping its own scroll position, cursor, zoom,
read mode and outline. Use it to read one part of a long file while
writing in another.

- **Names.** The views are labelled `Name:1`, `Name:2`, … on the pane
  chips and in the window title, as in Word. The number goes away when
  one view is left.
- **One document.** There is one Save, one autosave setting, one undo
  history and one unsaved-changes state. Undo in one view can reverse
  what you typed in the other.
- **Undo while reading.** In a view that is in read mode or the reading
  view, Undo and Redo do nothing. Undo from a view that is not reading.
- **Closing a view** that is not the last one never asks to save: the
  document is still open in the other view. The save prompt appears
  when the last view closes.
- **Speech document.** When the document is the speech doc, sends land
  in one of its views: the one you pinned. Pin another view to move the
  target there; Select Speech Document lists each view on its own line.
  If the target view is closed, the lowest-numbered remaining view
  takes over.
- **Reload from disk** replaces the document under every view; the views
  stay open.
- **Not remembered.** "Remember my last workspace" and a layout switch
  reopen the document once.
- **Co-editing.** A document in a co-editing session cannot have a
  second view yet, and a session cannot be started (by command or by
  invite) on a document that has one. Close the extra views first.

- **Separate windows (single-pane).** Save works from any of the
  document's windows, and Save As shows its dialog in the window where
  you asked. The cloud badge shows in every window, and a "changed on
  disk" choice made in any of them applies to the document. Reload
  from disk replaces the document in all of its windows as one step
  you can undo. Single-pane New Window needs the desktop app; on the
  web, use the three-pane workspace.

Opening the same file a second time still focuses the copy that is
already open; New Window is how you get a second view on purpose.

### Moving content between panes

Drag a card, or a heading from a pane's outline, into another pane to
**copy** it there (the source keeps its copy). This is the same gesture
as [send-to-speech](#8-reading-and-delivering-a-speech).

---

## 8. Reading and delivering a speech

### Read mode

Click the **eye** in the ribbon (or bind a key to *Toggle Read Mode*) to
enter read mode — CardMirror's version of Verbatim's invisibility, with
two improvements:

**Convert Cards to Read Mode** (command bar; also *zap card*) makes that
view permanent for the selected cards, or the card at the cursor: the
tag, the cite, an undertag's read words, and the highlighted or
underlined text stay; everything else is removed. Paragraphs flow
together or keep their own lines to match the paragraph-integrity
setting above, and cites keep all their text when *Read mode: keep
entire cite* is on. Undo restores the cards.

- It hides everything that isn't read aloud: only **Tags, Cites,
  Analytics, and highlighted text** stay visible. Loose paragraphs,
  undertags, and un-highlighted body text disappear. Of a cite, only
  its cite-marked and highlighted words show unless you turn on
  *Read mode: keep entire cite* (Settings → General), which shows the
  whole citation. Cites that were **bolded by hand** instead of styled as
  cites still show: in the paragraph right after a tag or undertag, if
  nothing is underlined or emphasized and some text is bold, the bold
  reads as the cite (in a body paragraph the bold has to include a
  number, like a date). *Read mode: treat bold as a cite* (same place,
  on by default) turns that off; *Read mode: show undertags* (same place) brings the
  undertags back, whole; and *Read mode: show background color* (same
  place) keeps background-colored text visible beside the highlighting —
  handy after [Lock Highlighting](#colors-highlight-background-and-font-color)
  when you want the old pass on screen while you read your new one. None
  of them adds to the word count or read time.

- It **locks the keyboard**, so a stray key or trackpad twitch at the
  podium can't edit your file.

- **(fork)** **Copying copies what you see.** Text that read mode hides is
  left out of the clipboard, so copying and pasting from read mode gives
  you exactly what was on screen.

**(Fork)** Typing, pasting or running any other edit while read mode is on
shows a notice at the pointer, "Read mode is on, so this document can't be
edited. Turn read mode off to edit.", at most once every second and a half, so
a held key doesn't stack them.

Only a few editing actions are allowed in read mode. First, you can drop a
**reading-position marker** — red text like "Marked 7:32" at your cursor
(Verbatim's red-text convention), for when you stop mid-card. In read mode
it's deliberately effortless: **Space, Enter, or Mod-Shift-D** all drop one;
triggering it again on a marker removes it. (Red text stays visible in read
mode, so the marker shows.)

A card holds one marker at a time: dropping a new one removes any other
marker in that card. So if a card counts as marked and you can't see why
(a stray marker fragment, say), put the cursor in it and trigger the
marker twice — once to replace whatever was there, once to remove the
fresh marker — and the card is clean. Only the markers CardMirror writes
count: text you color red yourself, red text from a Verbatim file, and
the "redden text after a marker" tint baked into a Word export are just
red, and never make a card marked. A marker you've typed into or half
deleted stops counting the next time the file opens.

You can also drop a marker while editing — **Mod-Shift-D** works any time
(Space and Enter only stand in for it inside read mode).

**(Fork)** While the **speech timer is running**, the marker says how far into
the speech you are ("Marked at 2:15") instead of the clock time, so you can
say "marked at 2:15" out loud and the other team can find the card. With the
timer stopped it falls back to the clock ("Marked 7:32").

**Mark Card** marks the whole card the cursor is in (rather than a spot inside
it) — **Mod-Alt-D** by default, rebindable under Settings → Keyboard, and in
Search Everything (it is not in the Card menus). It drops the same red marker at the
end of the card and counts for Marked Doc; run it again to unmark. It works in
read mode too.

Keyboard shortcuts for commands that don't change the document you're
reading keep working in read mode — Send to Speech (the backtick by
default), copy, navigation, the timer — exactly as their ribbon buttons
do. Typing is simply ignored.

Second, you can perform **click-and drag** actions - move headers around in
the document, add received cards to your document, or grab cards from the
Dropzone.

Comments work in read mode as well — add one to a selection, reply,
resolve, or delete — since a comment only anchors to the text and never
changes it, just as private notes, AI questions and flashcards (which
don't live in the document at all) have always worked while reading.

Copying from a document in read mode copies what you see: the
highlighted body, the cite text, and the headings — not the whole card
underneath. It follows the other read-mode settings (keep entire cite,
show undertags, show background color), so the clipboard matches the
screen — including returns: with *Read mode: preserve paragraph
integrity* off, a card's body paragraphs copy as the single flowing
paragraph you see; on, each keeps its own line. If you'd rather a copy
in read mode take the full card, turn off **Read mode: copy only what is
shown** (Settings → General).

Press the eye again to exit. In the
[multi-doc workspace](#7-the-multi-doc-workspace), read mode is
per-pane, so one slot can be a reading surface while another stays
editable.

### Auto-scroll

Click the **chevrons** button next to the eye (or run *Toggle
Auto-Scroll* from the command palette) to scroll the document on its
own, paced to how long the content under it would actually take to
read aloud — the same read-aloud math and reader rate behind the
[read-time estimates](#read-time-estimates) below, just applied
continuously instead of shown as a number. Dense highlighted stretches
scroll slowly; tags, cites, and unhighlighted filler scroll faster.
It paces against your **first configured reader** (Settings →
General → "Readers for read-time estimates").

It works in either mode, but is most useful combined with read mode:
with everything that isn't read aloud already hidden, the scroll
speed tracks your actual delivery pace almost exactly — a hands-free
teleprompter for practicing a speech. Any manual scroll, wheel, touch,
or click hands control straight back to you and stops it; running out
of document does too. In **Reading view** (the book) there is nothing to scroll, so it turns the pages
instead, giving each page as long as it takes to read aloud at your first reader's
rate; flipping a page yourself stops it.

**(Fork)** **With the speech clock.** Once the speech clock has started (and
**Show pace guides** is on), Auto-Scroll follows the
[reading-position marker](#the-speech-and-prep-timer) instead of pacing by the reader's
rate: it keeps the blue bar on the reading line, at the bar's own pace and by its own
rules, and stops when the bar reaches the end of the document (in Reading view it turns
to the page the bar is on). The outlined bar isn't drawn then, since it would sit on the
blue one. With the clock not started, or the bar hidden (a masterfile, no reader speed),
it paces by the reader's rate as above. The mode is chosen when Auto-Scroll starts, so
starting the clock later does not move a running scroll.

**(Fork)** **Start and pause together** (Settings → Appearance → Timer display →
*Start and pause Auto-Scroll with the timer*, off by default). The Auto-Scroll button
then also starts the speech clock (a speech time must be loaded; a prep clock is never
touched), and pausing the clock stops Auto-Scroll. Stopping Auto-Scroll, however you
stop it, leaves the clock running. The timer's own Start button starts only the clock and the blue bar. Escape, Page Up/Down, Home, End and the up/down arrows
stop it as well. **(Fork)** While it runs, a small **Auto-Scroll** card shows the pace in
words per minute with **◀** and **▶** buttons (**Shift**-click for bigger steps) and a
**Stop** button; drag it by its title to move it. The buttons change the pace for this run
only and work even while the clock is running: the first press lets go of the blue bar
and paces by the adjusted reading speed (the clock and its bar carry on). Switching focus to another pane (in the
multi-doc workspace) also stops it — it never keeps scrolling somewhere
you're not looking.

### Reading view

Click the **book** in the ribbon (or bind a key to *Toggle Reading
View*) to flip the document into Word-style full-screen pages: one to
three columns sized from the pane's width, flipped a whole screen at a
time. It's built for reading a speech without scrolling — every flip
lands on a clean page boundary, and tags and cites are kept with the
first line of their card so nothing strands at a column bottom.

Flipping: **←/→**, **PgUp/PgDn**, **Space / Shift-Space**, one
mouse-wheel click (or one trackpad swipe), or the click zones at the
left and right edges. **Home/End** jump to the first and last page,
and the indicator at the bottom shows where you are. The navigation
pane stays available — clicking an entry lands on the page containing
it.

Like read mode, reading view locks editing; dropping a
[reading marker](#read-mode) is the only edit allowed (drag-and-drop
is disabled entirely here). The two combine well: read mode strips the
document down to what's read aloud, and reading view paginates
whatever is showing — together they're a teleprompter. Reading view is
per-document in the [multi-doc workspace](#7-the-multi-doc-workspace),
so stack your speech docs in one slot, flip each into reading view as
you finish prepping it, and full-screen the slot when you stand up.

The maximum-text-width accessibility cap bounds the column width, and
page flips animate by default — **Reduce animations in reading view**
(Settings → Accessibility) or the global reduce-motion preference
makes them instant.

### Read-time estimates

The status bar shows live read-time estimates — how long the visible
(read-aloud) content would take to deliver. Configure your readers in
**Settings → General → "Readers for read-time estimates"**: each reader
is a name plus a words-per-minute rate, and you can list as many as you
like. Each reader can also carry an optional **second rate for tags,
analytics, and cites** — most people deliver those faster than
highlighted card bodies. Leave it blank ("same") and the main rate
covers everything; set it, and every readout splits the math (the Word
Count dialog shows both, e.g. "200 / 260"). The **first two** readers appear live in the status bar; the
numbers update as you highlight and trim. Words you un-bold inside a
tagline are left out, since a tagline is read in bold **(fork)**.

**Lay-speaking times** **(fork)**. A reader can also have a **lay-speaking**
rate, a slower pace for a lay judge. The readers editor has two parts split
by a divider: **Flow speaking** above (each reader's name, rates and order)
and **Lay speaking** below, where you enter each reader's lay rate, plus an
optional lay rate for tags and cites (blank means the lay rate covers
everything, the same as in the flow list). Leave a reader's lay rate blank if
they don't have one.

To switch, **click the read times** in the status bar (or in a pane's footer
in the three-pane workspace; each pane switches on its own). In lay mode the
times turn blue; that's the only sign. A reader without a lay rate shows "—"
in lay mode, so you can see who still needs one. If neither reader shown in
the bar has a lay rate yet, clicking does nothing. The readers editor also
links to an online reading-speed test.

**(Fork)** Right under the readers, **Default read-time speed** (**Flow** or
**Lay**) sets the speed a document starts on, so you don't have to click to lay
every time you open one. A document you have switched yourself keeps its own
choice. Lay only takes effect once a reader shown in the bar has a lay rate;
until then everything starts on flow.

A word counts once even if its formatting changes partway through — an
underline that stops mid-word, or a highlight that switches color. When
only part of a word is highlighted (the **U** and **S** of "United
States"), each highlighted piece still counts as a word, since that is
what you say aloud.

Click the word count (the **Σ** button / Word Count) for the full
breakdown — that dialog shows the read time for **every** reader on your
list, not just the two in the bar, and the word count and read time for
the current selection.

The bar also shows a second, **enclosing-container** readout — the read
time of the smallest structure your cursor is inside: the **card**, the
**analytic**, or the **block section** (a block heading through the next
equal-or-higher heading): `Doc · Amy: 8:12 | Card: 42 ·
Amy: 0:31`. Select text and the second readout shows the **selection's**
time instead. On pocket or hat headings (and content outside any card
or block) it stays quiet — the whole-doc number covers those scales. In
the three-pane workspace, each pane's footer tracks its own cursor.
Controlled by **Settings → General → "Live read time for the enclosing
card / block"** — on by default, and cheap even on large files (the
count is cached per container, so moving the cursor doesn't re-count
anything). Turning it off restores the plain whole-doc readout exactly
as it was.

The whole-document number itself can go too: **Settings → General →
"Live word count for the whole document"** (on by default) turns off the
first readout, leaving the bar to whichever of the others you keep — handy
on a narrow window with room for only the specific counts. A live selection
still shows while that setting is on, and the Word Count button (Σ) always
has the whole-document count on demand.

The readouts' left-to-right order is yours too: **Settings → General →
"Order of the live word counts"** offers every arrangement of Doc, Card,
and Left, with one order **while editing** and another **in read mode** —
a reader often wants what's left first and the whole-document number last,
an editor the reverse. Readouts you have turned off simply drop out of the
order. In the three-pane workspace each pane follows its own read mode.

A third readout — **what's left to read** — is available and **off by
default**: turn on **Settings → General → "Live read time for what is
left to read"** and the bar appends everything still ahead of where
you are **scrolled to** — from the line you're reading, about a third of the way
down the window, to the end of the document — with each reader's time for it: `Doc · Amy: 8:12 | Card: 42 · Amy: 0:31 | Left
· Amy: 5:20`. Only read-aloud text counts, same as every other readout,
so trimming highlights lowers it. It follows the scroll, not the cursor
(a speaker reads about a third of the way down the screen, and the caret is
wherever you last clicked), and updates as you scroll. In Reading view it counts
from the page in view. It's cheap on large files
too: CardMirror keeps a running total per section of the document, so a
new position only re-counts the card or paragraph it lands in.

By default the primary readout always reflects the **whole document**.
Turn on **Settings → General → "Live selection word count"** to have the
bar switch to the **selection's** word count and read time the moment you
select text — handy for checking how long a block will take before you
send it. It's off by default because re-counting on every selection
change can lag on very large files; with it off, use the **Σ** button to
get a selection's read time on demand. (With the enclosing-container
readout on, a selection's time already appears in the second readout
either way.)

### The speech and prep timer

The ribbon's **timer** button shows or hides a compact timer panel for running
speeches and prep in a round. Left to right it holds **Reset** (↻, which resets
every clock) stacked over **Pop out** (⇱, desktop only), the big **time
display**, **Start / Pause** (▶), three **speech preset** buttons, and the
**Aff** and **Neg** prep clocks.

- **Speech timer.** Click a preset to load that length — the presets come from
  the active timer profile (College, High School, or Pomodoro) — then Start /
  Pause to run it down. As the clock crosses each configured **alert point**
  (Settings → Appearance → Timer display; e.g. "60, 30, 5, 3, 1" seconds
  remaining) it can flash red, play a short beep, or both — see the Audible
  alerts bullet below. When time runs out, the display turns solid red and
  stays red until you re-arm that clock — load a preset, hit Reset, or type
  a new time. (Pausing or switching clocks doesn't dismiss it; the sound,
  if on, is a single double beep, never repeated.)

- **Stopwatch.** With the speech clock at **0:00** — after Reset, or after
  typing 0:00 — press Start and it counts **up**; a small **▲** before the
  time marks the count. Pause and Start work as always, and no alert points
  flash or beep on the way up. Load a preset, type a time, or press Reset
  to return to a countdown. When a countdown has run out, pause it and press
  Start to count the overtime, still in red. Prep clocks never count up: a
  prep balance at 0:00 is spent.

- **Reading-position marker** *(fork)*. A blue bar in the margin between the
  outline and the speech document shows where you should be reading by the clock.
  It appears once the **speech** clock has started and the first reader has a
  speed set (it stays when you pause and goes away when you reset), starts at the top of the document and moves down at the steady pace
  that finishes the whole document exactly when the speech time runs out (whatever
  the document's length or your wpm), so you can see how far ahead or behind you
  are without looking at the timer. It follows read mode and the flow / lay toggle. It stays hidden when the
  document is more than three minutes longer than the speech, which is probably a
  masterfile. The bar glides down smoothly rather than line by line; unhighlighted
  text takes no reading time, so it rushes through that text instead of jumping.
  While **Auto-Scroll** runs by the reader's speed, a second, outlined bar marks
  the line it thinks you are reading; when the clock has started, Auto-Scroll
  follows the blue bar itself (see [Auto-scroll](#auto-scroll)). **Show pace guides** (Settings → Appearance →
  Timer display, on by default) turns this and the time left under the timer
  (next item) on or off together.

- **Pace under the timer** *(fork)*. With **Live read time for what is left to
  read** on (Settings → General → Word counts), a line under the timer compares
  the clock with the **first reader's** read time for what's still unread in the
  speech document, judged against the pace that fits the whole document into the
  whole speech (so you start **On time** whatever the document's length):
  **On time**, **Too slow** or **Too fast**, with how many
  minutes and seconds you're off by. It only appears while the **speech** clock is
  counting down: not when it's paused, on a prep clock, or counting up as a
  stopwatch. With **Show pace guides** on (Settings → Appearance →
  Timer display, the default) you also see that reader's time left on the same line
  whenever the timer is open, even with the clock stopped. That moves it out of the bottom bar's
  "Left" readout; if the timer is hidden or popped out, the bottom bar shows it
  again. The time reads **Left 3:07** and follows the lay-speaking toggle of the
  document it's counting (in three-pane mode, that pane's). It sits in a small
  line under the timer's digits, inside the timer's own box, so the ribbon keeps
  its normal height. A small dot before the time shows the verdict on a sliding
  scale: green when you're on pace, shading through yellow and orange to red the
  further behind you are, and through teal to blue the further ahead (hover the
  text for the words and numbers).

- **Pop the timer out** *(desktop)*. The **⇱** button moves the timer into a
  small floating window that stays on top of every app — handy for keeping
  speech and prep time in view while reading a speech doc or anything else.
  While popped out, the timer leaves the CardMirror ribbon entirely (it is
  never in both places); the float drives the same shared clocks, and its **⇲**
  button — or closing the float, or hiding the timer from any window — pops it
  back in. Drag anywhere on the float to move it. The timer always starts a
  fresh launch inside the app; pop it back out when you need it.

- **Audible alerts** *(off by default; Settings → Appearance → Timer display)*.
  An accessibility option that plays a short beep at each alert point and a
  distinct double beep when time runs out. Exactly one sound plays no matter
  how many windows are open — the popped-out timer included — and the beeps
  stay on time even when CardMirror is buried behind other apps. Volume is
  adjustable.

- **Prep clocks.** Click **Aff** or **Neg** to run that side's prep; each keeps
  its own remaining balance and only counts down while it's the running clock, so
  you can switch sides freely. When a prep clock is loaded, the big display takes
  on that side's styling — the **Prep button label style** setting (text `A:` /
  `N:`, color, or both) now also marks the display, so it's clear at a glance that
  the time shown is prep, and whose.

- **Edit a clock.** While a clock is **paused**, click the big display to type a
  new time — either **`MM:SS`**, or bare digits keypad-style, where the last two
  digits are seconds (`800` → 8:00, `130` → 1:30; one or two digits are just
  seconds, so `90` → 1:30). Handy if you started or stopped a beat late. For a
  prep clock the edit is saved to that side's prep balance, so it sticks when
  you switch clocks and back (until you Reset).

- **Switching profiles.** The **Cycle Timer Preset** command (unbound by default
  — assign a key under Settings → Keybindings) cycles the profile College → High
  School → Pomodoro, applies that profile's durations, and pops the timer into
  view. You can also set the profile and edit each profile's speech durations and
  per-side prep total under Settings → General; the compact layout lives under
  Settings → Appearance.

- **Keyboard transport.** Eight more unbound commands drive the timer from the
  keyboard (assign keys under Settings → Keyboard): **Timer: Show / Hide
  Panel**, **Timer: Start / Pause**, **Timer: Start Speech Preset 1–3** (loads
  that preset *and* starts it counting), **Timer: Start Aff Prep** / **Start
  Neg Prep** (switches to that side's clock and starts it), and **Timer:
  Reset**. Apart from Show / Hide, they only fire while the timer panel is
  visible, and — like the buttons — a press in one window drives the clocks in
  every window.

### Arranging windows around the speech doc

**Arrange Windows** (Speech group; unbound by default — give it a key under
Settings → Keyboard shortcuts) does what Verbatim's Window Arranger did: the
speech doc's window takes one side of the screen and every other CardMirror
window takes the other side, all full height, the others stacked exactly on
top of one another so you flip between them without hunting. The window you
ran it from stays in front. **Settings → General → Workspace** sets which side
the speech doc takes (right, like Verbatim, by default) and its share of the
width (50% by default). With no speech doc marked, every window goes to the
docs side and a note says so.

In the three-pane workspace the same command works on slots instead of
windows: the speech doc moves into the slot on the chosen side, every other
document stacks into the middle slot with the one you were reading on top,
the far slot empties, and the two share the width by the same percentage.
Opening a third document, expanding a slot, or emptying one hands the widths
back to the normal layout. Desktop only — a browser cannot place its own
windows.

New Speech Document normally asks which slot to use. Turn on **Settings →
General → Workspace → New speech documents open on the speech doc side** (off
by default) and it skips the question: the new speech doc opens in the slot on
the side set above (Slot 3 for right, Slot 1 for left), so it's already where
Arrange Windows would put it.

To have the speech doc marked for you, turn on **Settings → General →
Workspace → Mark the first document in the speech doc slot as the speech doc**
(off by default). While no speech doc is marked, the first document you open or
create in the speech-side slot (Slot 3 for right, Slot 1 for left) gets marked.
Once a speech doc is marked, nothing changes, and moving a document between
slots never marks it.

### Moving and snapping a single window

Two sets of commands place the window you are in on its screen. Both are
desktop only, act on the whole CardMirror window (in the three-pane workspace
too — slots keep their own Mod-1/2/3 moves), and have no ribbon button and no
key by default: run them from the Search Everything palette, bind them under
**Settings → Keyboard shortcuts**, add one as a custom ribbon button
(**Settings → Appearance → Custom ribbon buttons**), or say them with voice
control. They are listed under **Window** in the shortcuts reference.

**On macOS, CardMirror offers once to bind the four Move Window commands to
⌘ + the matching arrow key.** The question appears the first time you run a
version that has these commands — at the end of the UI tour if you are new,
otherwise shortly after launch. Saying yes means ⌘← ⌘→ ⌘↑ ⌘↓ move the
window instead of jumping the cursor to the start or end of the line or
document (⇧⌘ + arrows still select to there, and ⌘ + arrows keep working
normally inside text boxes such as Find). Saying no leaves everything as it
was. **Ask me next time** brings the question back at the next launch. Either
way you can add, change or remove these keys at any time under **Settings →
Keyboard shortcuts** (the **Window** group). You are not asked if you have
already set keys for these commands yourself or use ⌘ + arrows for something
else. Windows and Linux are not asked: both already move windows with the
Windows / Super key and the arrows.

**Move Window Left / Right / Up / Down** work the way Win+Arrow does on
Windows: what happens depends on where the window already is.

- From a free-floating window: Left and Right snap it to that half of the
  screen, Up maximizes it, Down minimizes it.
- From a half: Up and Down move it into the top or bottom corner on that side.
  Pressing further into the edge you are on (Left from the left half) does
  nothing. Pressing toward the other side restores the window to its earlier
  size and place — so switching sides goes through the middle and takes two
  taps.
- From a corner: Left and Right cross straight to the other corner in that
  row; Up from a top corner maximizes, Down from a bottom corner minimizes;
  the other vertical step returns to the half.
- From maximized: Left and Right snap to a half, Down restores, Up does
  nothing.

**Window: …** commands snap straight to a fixed place regardless of where the
window is: **Left Half**, **Right Half**, the four **Corners**, **Left /
Middle / Right Third**, **Left / Right Two Thirds**, and the six **Sixths**
(each third split top and bottom). **Maximize Window** and **Restore Window
Size** round out the set. Thirds and sixths are reachable only this way; the
Move commands treat a window sitting in one as free-floating.

Restore puts the window back where it was before a Move or Snap command first
took it off its free position. CardMirror remembers that per window for the
session; with nothing to go back to (a fresh launch, or the old spot is on a
monitor that is gone) it centres the window at a comfortable size instead.
Positions are judged from the window's actual geometry, so a window you have
dragged by hand into a half or a corner counts as being there.

### Switching windows

**Switch Window** (**Ctrl+Tab** by default, on macOS too) opens the Search
Everything palette on your other CardMirror windows — the `w` prefix — with
the one you were in most recently at the top. Press **Enter** to go straight
back to it, or type part of a document's name to jump to that window. Press
**Ctrl+Tab** again while the list is open to move down it (**Ctrl+Shift+Tab**
moves up). A minimized window is restored. It's the quick way between windows
where the operating system's Alt+Tab mixes CardMirror in with every other app.
Desktop only.

**(Fork) Window pills.** Every list that names windows labels them the same way: **This window** and **Minimized** (and **Last viewed** in the chooser).
You'll see them in the "which window?" chooser that opens when a file or a new document needs a home (a window busy with Compare
documents is shown greyed, with a **Comparing documents** pill, and can't be picked), in the tray you drop a pane's title chip on,
in **Select Speech Document**, and here. When you open a file from Finder or the Dock, the chooser also marks the window you were
looking at with **Last viewed**. The chooser stays in alphabetical order with the same number keys; the pills only tell the windows apart.
The speech doc is marked on its own name rather than on the window, in every one of those lists: the document's name is in amber with the speech mic
at its left, so you can see which document it is. A long name wraps onto the next line in the chooser. A window you named shows only its name in the tray, so it keeps a
**Speech doc** pill there.

In the three-pane workspace, Ctrl+Tab keeps its existing job there: it cycles
the focused slot's documents (hold Ctrl, tap Tab, release to switch).

### Memory and CPU use **(Fork)**

**Memory and CPU Use** (from the command palette, or bind it a key in the
shortcut settings) shows what each CardMirror window is using: its documents
(stacked ones included), whether it is the window you're in, in front, behind,
minimized or hidden, and its memory and CPU. Each window runs as its own process,
so these are that process's numbers. Below the windows are the other parts of the
app: the main process, graphics, file search and so on. It updates every two
seconds while open. **Copy** puts the numbers on the clipboard as plain text, so
you can paste them into a bug report. CPU is a share of one core. Desktop only.

### Send-to-speech and the dropzone

Assemble a speech document by sending cards into it:

1. **Mark a speech doc.** Open the document you'll read from and mark it
   as the active speech (in the Speech group, or *Mark Active as Speech*).
2. **Send cards.** From a source file, press **`` ` ``** (backtick) to
   send the current card or selection to the speech doc at your cursor,
   or **Alt-`` ` ``** to append it at the end. You can also drag a card or
   heading across panes. **(Fork)** A small notice at the bottom of the window
   confirms it: the speech mic, **Sent to speech doc**, the tag that was sent,
   and a pill saying **at cursor** or **at end**. It shows whether the speech
   doc is in another pane, window or tab. Its **Undo** button takes the card
   back out of the speech doc, as long as you haven't done anything else there
   since (it says so if you have; the speech doc's own Undo still works). A
   newer send replaces the notice, and a speech doc in a live co-editing
   session has no button.
3. **Read.** Switch the speech doc to read mode; everything that isn't
   read aloud (loose paragraphs, undertags, un-highlighted text) drops
   away, leaving what you'll deliver.

The **dropzone** is a holding shelf: press **Mod-`` ` ``** to send a card
there and pull it back later — useful for parking common evidence temporarily,
or parking a card you know you need but are not sure where to put yet.
**Preview** on a shelf row opens the cards full-size in a read-only view,
with a nav pane beside them, so you can check what you parked without
inserting it; **Copy to clipboard** there copies the cards for pasting
anywhere, and **Close** (or Esc) puts the preview away. A **Read mode**
button in the preview shows only the marked text, and it stays on for later
previews until you turn it off.

The dropzone pill and the **Send** and **Receive** pills (if collaboration
is on) sit together in one row at the bottom-left of the editor, and all
three open the same way: click one and its list rises above the row, and
the pill you clicked is outlined in blue. Every list starts at the row's
left edge and can run as wide as the editor, whichever pill opened it, so
that outlined pill is what tells you which one you're looking at. The
shelf's **Clear** button sits at the bottom of its list.

### Saving a send doc

When it's time to share a speech with the judge or opponent, use the
**Send Doc** options described under
[Saving and file formats](#16-saving-and-file-formats) — a clean copy
with comments, analytics, and undertags stripped — either through Save As
or in one keystroke with **Save Send Doc (Mod-Alt-S)**.

### Saving marked cards

To send a copy of just the cards you marked in your speech, use **Save Marked Cards** 
— it pulls just those cards out and saves them on their own, in the format you set 
for marked cards (Settings → Files → *Marked Cards format*; `.docx` by default). 
Two ways in: the **Marked Doc** option in the [Save As](#save-as) dialog, and a **Save Marked Cards** 
command (default **Mod-Alt-M**, rebindable) that saves silently to a destination you 
choose under Settings → *Marked Cards destination* (the source file's folder, or a 
fixed folder), using the `MARKED_` filename prefix and the Marked Cards format — mirroring 
Save Send Doc. It keeps cards only (analytics and headings are dropped); if nothing is marked,
it does nothing and tells you so. Card numbers are frozen into the saved copy as text (see
[Send Doc](#16-saving-and-file-formats)), so the marked cards keep the numbers they had.

### Saving a starred doc

**(Fork)** To send a copy of just what you starred in the outline, use the
**Starred Doc** option in the [Save As](#save-as) dialog, or the **Save Starred
Doc** command. The command has no shortcut by default; run it from the command bar or bind
a key. It saves silently to a destination you choose under Settings → Files →
*Starred Doc destination* (the source file's folder, or a fixed folder), in the
*Starred Doc format* (`.docx` by default), with the `STARRED_` filename prefix —
the same way Save Send Doc and Save Marked Cards work. A starred card or analytic
is kept whole, and a starred pocket, hat or block is kept with everything under it.
Each kept piece also keeps the pocket, hat and block *headings* above it, so the
copy has the same outline; other blocks and hats under those headings, and their
titles, are left out. Card numbers are frozen into the copy as text, or removed, per
*Starred Doc card numbers*. If nothing is starred, the command does nothing and
tells you so.

### Printing

**(Fork)** **Print…** (default **Mod-Alt-P**, rebindable; also File → Print… on
macOS, the File group in the ribbon, and the command palette) prints the document
you're working in through your computer's own print dialog — pick the printer or
"Save as PDF", paper size, copies and page range there. The paper copy is the
document as it looks on screen: highlighting, underlining, emphasis boxes and card
numbers print, headings stay with the card under them, and a card that fits on a
page isn't split across two. A document in the dark theme prints in light colors on
white. **Read mode** prints what read mode shows, so turning it on first gives you
a condensed read-aloud copy (just tags, cites and highlighted text); if read mode
is hiding everything, nothing opens and you get a notice instead. In the
multi-doc workspace it prints the focused pane's document. In a browser the
browser's own print dialog opens, and its File → Print menu prints the same way.
(Mod-P itself is Insert Received Card, and Insert Received Card at End of doc
moved to **Mod-Alt-Shift-P** to make room.)

---

## 9. Collaboration

There are two collaboration features: **card sharing** (send cards to
another machine) and **co-editing** (edit a document together in real time).
Both are off until you enable them, and both are end-to-end encrypted — the
relay server that passes traffic along sees only scrambled data. Both work
in the desktop app.

### Setting up

1. In **Settings → Collaboration**, turn on **Enable collaboration**. Two
   pills — **Send** and **Receive** — appear next to the dropzone, and your
   machine gets a **pairing code**, shown in the same settings section.
2. Swap codes. Give your code to anyone who should be able to send to you.
   To send to *them*, paste the code they gave you under **Recipients** and
   give it a name.
3. To cooperate just once, run the **Start Collaboration Session** command from
   the command bar. This will copy a document code to your clipboard. Anyone you
   share this code with will be able to collaborate on your document by running the
   **Join or Rejoin Collaboration Session** command and pasting the code. 
4. Optional, all in the same settings section:
   - **Groups** — a named set of recipients; sending to a group sends to
     every member. The **↑ / ↓** arrows reorder recipients and groups, and
     the Send pill lists them in that order.
   - **Export contacts… / Import contacts…** (under the Recipients list)
     save some or all of your recipients to a file, and add the
     recipients in such a file that you don't already have. Export asks
     who to include, with everyone ticked to start. Import never removes
     or renames anyone you already have. Groups, stars and "hidden" are
     not part of the file.
   - **Star** one recipient or group to make it the target of the
     one-keystroke commands mentioned below (starring another moves the
     star).
   - **Your display name** — stamped on cards you send and on your cursor when
     co-editing, so someone who hasn't named your code yet still sees who it's from.
   - **Blocked senders** — cards and invites from these codes are dropped
     silently.

**Debate Decoded account.** A linked paid membership is required for card sharing and co-editing on the official relay. To link: click **Open the connect page** in the settings row (or visit
[debate-decoded.ghost.io/cardmirror-connect](https://debate-decoded.ghost.io/cardmirror-connect/)),
sign in, and paste the code the page shows into the settings row. Codes are
single-use and expire after ten minutes. A membership covers **two
machines**; linking a third shows your linked machines and asks which one to
unlink (older relays unlink the oldest automatically).
**Disconnect** unlinks this machine; regenerating your pairing code also
unlinks it.

### Sending and receiving cards

**Send:** drag a card — from the document, the dropzone, or the Receive
pill — onto the **Send** pill. It expands into your recipients and groups;
drop on a row to send. Dragging a **multi-selection** (from the nav pane)
sends everything as **one bundle**: the recipient sees a single item and
takes the whole set at once. **Send to Starred** sends the card under the
cursor (or the current selection) to your starred target without opening
the pill; **Send to Recipient** (unbound by default — run it from the
command bar or give it a key) does the same but asks which contact or
group to send to first.

**Subjects.** A send can carry a one-line subject (up to 120
characters), shown in bold at the top of its row in the recipient's
Receive pill, above the card's name. Two ways to add one while dragging
a card over the Send pill:

- Drop on the **pencil** at the end of a recipient's or group's row.
  A small dialog asks for the subject and shows the row they will see;
  leave it blank to send without one.
- Drop on **Send custom** (bottom left of the pill). Its dialog lets
  you tick any number of your contacts, and/or paste a pairing code
  for a one-off send to someone who isn't a contact, then add a
  subject. The preview redraws as you type.

Someone on an older version still receives the card; they just don't
see the subject. Co-editing invites have no subject.

The pill's bottom does more than send. **Clicking** the pill opens it
with **Start session** (the same flow as the Start Collaboration Session
command, for the current document) and, in a column on the right, the
collaboration-settings gear over an **Add contact** button (the
person-plus glyph: paste a pairing code, name them, and they join the
bottom of your recipients). Once the document is in a session, the
left side becomes a two-by-two set of copy buttons: **Copy edit code**
and **Copy edit link** on the top row, **Copy view code** and **Copy
view link** below. Codes are for teammates joining from CardMirror;
links open the session in a browser for someone without the app. *Edit*
gives a co-editing seat; *view* makes the person a **spectator** who sees
every edit live but cannot change anything (see
[Spectators](#spectators)). Each contact row carries two invite buttons
to match: **Invite to collaborate** and **Invite to spectate**. While
**dragging**, the bottom becomes two drop zones:
the left sends the card to a pasted pairing code as a one-off (no contact
saved), and hovering the right opens a list of people who **recently sent
you** things — drop on one to send back, no pairing setup needed.

Recipients you rarely send to can be **hidden** (the eye button in
Settings → Collaboration → Recipients): a hidden contact disappears from
the pill without being deleted — groups still reach them, and a hidden
starred partner still gets Send to Starred. **Recent senders** in the same
settings tab lists everyone who recently sent you cards or a session
invite; add them to your recipients (and name them) or block them from
there.

**Receive:** incoming cards land in the **Receive** pill, which flashes
and shows a "total · N new" badge. Click it to open the inbox above the
pill row; each row shows the card's label, who sent it, and when. From a
row:

- **Click** inserts the card at the cursor; **Alt-click** appends it at the
  end of the document; or **drag** it in like any dropzone item. "At the
  cursor" snaps to where a drag would drop that content — a card between
  cards, a hat between hats — at the nearest such slot, or at the first slot
  after the cursor with **Insert at cursor: headings go after the current
  section** on (Settings → Editing). Inserting
  copies — the card stays in the pill until you archive or delete it. A session invite shows
  as its own row with a **Join** button, or **Watch** when you were invited
  to spectate. A bundled
  multi-selection send shows a **×N** count and is taken as one piece —
  click, drag, and ✕ all act on the whole bundle.
- **Preview** opens the **Inbox** on that card (see below), so you can
  see what someone sent before it goes anywhere.
- Each row ends with **Archive** (the lidded box) and **Delete** (the
  bin). Archive keeps the item but takes it out of the pill and the
  inbox; Delete removes it for good.
- **Clear**, at the bottom of the list, empties the inbox (a sender can
  always send again). Archived items are not touched.
- **Inbox**, beside it, opens everything you have received in one
  window that fills the app (also the **Open Inbox** command; **Open
  Archive** opens it on the Archive tab). See
  [The Inbox](#the-inbox) below.
- Inserted cards fold in the nav pane to your current outline depth
  instead of arriving fully expanded.
- **Mod-P** inserts the most recently received card at the cursor, and
  **Mod-Alt-Shift-P** appends it, without opening the pill (both rebindable).
  Either way the card is marked read — it is in your document now — so
  the badge and the arrival flash stop counting it; it stays in the list.
- **Preview Received Card** opens the Inbox on the most recent item
  without inserting it — unbound by default; give it a key under
  Settings → Keyboard shortcuts.

#### The Inbox

The Inbox is a window over the app with your messages listed on the
left and the selected one on the right. Close it with the × or Esc.

**The list.** Two tabs: **Inbox** and **Archive**. Every received card
and session invite is here, newest first; click through them or use the
up and down arrow keys. Selecting a message marks it read. Each row has
its own **Archive** and **bin** buttons, and a tick-box under its type
chip: tick several messages and a bar appears above the list to
**Archive**, **Move to inbox** or **Delete** them together (Delete asks
once first).

**The Archive** is for messages you want to keep but not look at. An
archived message is out of the inbox, the Receive pill and its counts;
it keeps its name, note and tags, and **Move to inbox** brings it back.

**Search.** The box above the tabs searches the inbox and the Archive
together. Inbox matches come first, the Archive's below under their own
heading. Within each, the best match is first: a match in the subject,
then in the sender's name, then in the content (a heading, then a cite,
then the body), then in your own tags and note. Matching is as in Find:
case is ignored, any dash matches a hyphen, `...` matches `…`, and
straight and curly quotes match. A tab clicked while searching ends the
search.

**Filter**, beside the search box, narrows the list (and a search) by
who sent the message, when it arrived (today, the last 7 or 30 days),
and tag.

**The message.** For a card: a full-size, read-only view. Its outline
starts hidden; the small tab on the view's left edge opens it and the ×
on the outline closes it, remembered per message, and you can drag the
line between the outline and the card to resize it. A session invite
has no preview: it shows what you were invited to and a **Join** (or
**Watch**) button. Above the view:

- **The subject**, which you can edit to give any message a name of
  your own. It replaces the sender's subject on your machine only and
  shows in bold on the message's row here and in the Receive pill.
- **Tags**: tick any of your tags in the pop-up, or type to narrow the
  list or create a new one. Tags are yours alone.
- **Archive**, **Delete**, **Make quick card**, **Copy to clipboard**,
  **Send to speech** (live while there is a speech document), **Send to
  dropzone** (live while the shelf is on in Settings), **Block sender**
  (hides everything from that sender; undo it under Settings →
  Collaboration → Blocked senders), and the **Read
  mode** eye (shows only the marked text; stays on for later messages
  until you turn it off).

**Make quick card** saves the message to your
[Quick Cards](#6-quick-cards): its subject becomes the name (or its
first heading, with no subject), and its tags, note and content come
along. The Inbox closes and Manage Quick Cards opens on the new card.

**Notes.** The box under the view keeps a note about the message. Notes
are yours alone, stay on this machine, and go when the message is
deleted. A message with a note shows a small note icon in the list.

The flash is configurable — **Flash the Receive pill on a new card**: once,
every 10 seconds until you open the pill, or off.

The Receive pill also appears on the **Home screen** (bottom center), so
session invitations can be seen and joined without opening a document
first. Received *cards* still need an open document to insert into —
while the Home screen is up, inserting shows a note instead, and the
card stays in the pill.

**Delivery:** cards arrive instantly over a live push connection, with a
catch-up on every reconnect (waking from sleep included). Unretrieved cards
are deleted from the relay after **three hours**. 

### Co-editing

Up to **30 people** can edit one document live — typing,
cursors, and comments all sync, and simultaneous edits merge automatically. 
The document belongs to the **host**; everyone else edits a synced copy, 
and everyone keeps their copy when the session ends. A session is not a 
permanent shared document: when the host ends it — or after about a week 
idle — it's gone and participants retain local copies.

**Invite from your recipients:** click the **Send** pill and press the
invite button on a recipient or group row. That starts a session on the
current document and sends the invite; the recipient
gets a **SES** (session) row in their Receive pill and clicks **Join**.
**Invite Starred Partner to Session** does the same for your starred target
in one keystroke. Anyone in a session can invite others, not just the host.
Inviting requires the person's code in *your* Recipients list.

**Or use a share code:** run **Start Collaboration Session** (ribbon
**Collaboration** group, or the command bar). It confirms which document
you're sharing, then copies a **share code** to the clipboard — send it
however you like (**Copy Session Share Code** re-copies it). The other
person runs **Join or Rejoin Collaboration Session** and pastes it. The shared
document opens in a new window — in three-pane, you pick which pane.

### Spectators

Every session also has a **view code** and a **view link** (the Send
pill's *Copy view code* / *Copy view link*, the commands **Copy Session
View Code (Spectators)** and **Copy Session View Link (Spectators)**, or
a contact row's **Invite to spectate**). Whoever joins with one becomes a
**spectator**: they see the document and every edit live, with the same
caret, selection, copy-out and Save As as anyone else, but nothing they
do changes the document — typing, pasting, dragging, comments and
reading markers are all refused in their window, and the relay refuses
their credential for every write as a second lock. Editors see spectators
as a count ("· 2 watching" on the session chip and pane footers), not as
cursors. Spectators have their own cap (100 per session) separate from
the 30 editing seats, and anyone in the session can hand out view codes
and links, not just the host. Leaving is **Stop Watching**; the copy
stays and becomes an ordinary editable document, as it does when the
host ends the session. Spectating needs CardMirror 1.16 or newer on the
spectator's side: older builds don't recognise view codes at all, so a
view invite can never turn into an editing seat by accident. View-only
is a courtesy gate for trusted viewers, not a secrecy boundary — a
spectator holds the same document key as everyone in the room.

**Interruptions:** joiners past the 30-seat cap get a "session is full"
message and an offer to **watch instead** (join as a spectator); a seat
opens when someone leaves. Offline edits queue and sync on reconnect
(a notice appears only after a real offline stretch whose sync actually
changed the document). You can close the app entirely — the session is
saved under **Sessions** on the home screen, and rejoining syncs your
offline changes. If you saved your session copy to disk and later open
that **file** while the session still exists, CardMirror asks whether to
**rejoin** (the document reconnects in place) or **leave** (the file
becomes an independent copy) — editing the file outside a live session
would otherwise split it into two diverging copies with the same name. Switching
between single-pane and three-pane closes co-edited documents (the dialog
warns you); reopen them from the Sessions list. Each open document runs its
own independent session, so several can be live at once; in three-pane,
each pane's footer shows its own session's collaborators.

**Ending or leaving:** run **End or Leave Collaboration Session** — the
host ends it for everyone, a guest just leaves; either way each person
keeps their current copy. Closing a co-edited document asks whether to keep
the session (rejoin later from the Sessions list) or end/leave it now. The
✕ on a home-screen Sessions row: as host, asks whether to end for everyone
or just forget your copy; as guest, forgets your copy.

**Rejoining:** **Join or Rejoin Collaboration Session** (or **Join session** on the
Receive pill, or on a Mac **File → Rejoin Recent Session**, which lists the
same saved sessions as the home screen — **File → Open Recent** does the
same for files) opens with a box for a share code or invite link, ready to
paste into: paste and press Enter to join a new session. Below it are the
sessions you can get back into: saved copies (the same ones as the home
screen's Sessions list; rejoining syncs your offline edits) and sessions you
left in the last week, while they are still running. Click one to rejoin. A
session the host ended can't be rejoined and drops off the list; the ✕ on a
left session forgets it.

**Cutting cards in a shared document.** Cut (Cmd/Ctrl-X, or Cut in the
nav pane's menu) on a whole card or section does not remove it: the card
stays, dimmed and labelled *Cut — paste to move*, until you paste. Pasting
in the same document moves it, together with anything a partner typed
into it in the meantime. Delete removes it, Esc cancels, and copying or
pasting anything else ends the cut. Pasting into another document inserts
a copy there and removes the original when that document is open in the
same window. Cutting text inside a card works as usual.

### Privacy and self-hosting

Cards and sessions are end-to-end encrypted — the relay never sees content,
sender, or recipient, forgets card mailboxes after three hours, and deletes
idle session rooms after about a week. Sender codes are self-declared, so
**Blocked senders** is a convenience filter, not a security guarantee.

To run your own relay: the `relay/` folder of the repo deploys standalone
(one `docker compose up`; see its README). Set **Custom relay URL** (e.g.
`https://relay.example.com/relay`) and **Custom relay token** (the
`RELAY_TOKEN` you configured on it) in Settings → Collaboration. Everyone
collaborating must point at the same relay; leave both fields empty to use
the official relay.

---

## 10. Live views and linked copies

CardMirror can show one section of content in more than one place, kept
connected to its source. There are two flavors, and the difference is simple —
**do you want a window that shows the original, or make a self-updating copy?**

- A **live view** is a read-only window onto another section of *this*
  document. It always shows the source's current content — edit the source and
  the view updates instantly. You don't edit *through* it; you edit at the
  source. Nothing is duplicated.
- A **linked copy** is your own *editable* copy of a section, kept linked to its
  source so you can **Refresh** it and get nudged when the original changes. The
  source can be **another file** (pull a block from a backfile) or **this
  document**.

|                | This document | Another file |
| -------------- | ------------- | ------------ |
| **Live view**  | ✓             | —            |
| **Linked copy**| ✓             | ✓            |

**Make one.** From the command bar (Mod-Shift-Space, or the ribbon):

- **Insert Live View** / **Insert Linked Copy from This Document** — pick a
  section of the current document. The picker is a collapsible outline of your
  headings with a filter box — type a few letters to narrow it, use the arrow
  keys, press Enter to pick. A section you reach for often can be **starred**
  (the ☆ on its row): starred sections sit under **Favorites** at the top of
  the picker, one click with no search, and the arrow keys visit them first.
  Favorites are remembered per file on this computer; a document that hasn't
  been saved yet keeps them until it is closed.
- **Insert Linked Copy from a File** — open the Search Everything palette, dive
  into the source file (**Enter** or **Tab** on it), land on a heading — or on a
  card's tag, to copy just that one card — and press **Enter**. (From the
  ordinary palette, dive in with **Tab** and press **Mod-Enter** on the heading.) The source
  can be a `.cmir` or a Word `.docx`; for a Word file CardMirror adds a small,
  invisible bookmark so it can find the section again (nothing else changes), and
  declines if it can't. *(Making and refreshing a copy from a file is
  desktop-only — it reads the other file from disk; in-document views and copies
  work everywhere.)*

**Spot one.** A live view shows a **dotted green rail** that brightens on hover;
a linked copy shows a **solid teal rail**. In the navigation pane, both show
their content under a matching green rail so you can see at a glance which parts
of your outline are borrowed. A small glyph at the top-left opens the menu.

**Edit.** A *linked copy* is fully editable in place — cut, highlight, re-tag —
without unlinking. Once you change a copy so it no longer matches its source, its
glyph icon turns from an intact chain into a **broken chain** — a reminder that
your copy has diverged from the original (a Refresh would replace your edits). A
*live view* is read-only; to change what it shows, edit the source (use **Go to
source section** in the menu to jump there). Pressing **Enter** at the very
bottom of a live view starts a new line just below it.

**When the source moves on.** Separately from your own edits, a linked copy can
drift because its *source* changed. CardMirror marks such a copy with a small
colored **"source updated" dot** on the glyph (the menu says *Source has new
content · Refresh to update*) — it
checks when you open a document, periodically while it's idle, and on demand via
*Check Linked Copy Sources for Updates*. Nothing is overwritten until you
**Refresh**. (For a copy from *this document* the badge tracks the live section,
so it appears the moment the source diverges.) You can recolor the badge under
Settings → Appearance → Style colors ("Linked-copy source-updated badge"). A live
view never shows this — it's always current, so there's nothing to flag.

**Refresh** (linked copies). *Refresh Linked Copy* (command bar, or the glyph
menu) re-pulls the current source into the copy your cursor is in; *Refresh All
Linked Copies* does the whole document behind one confirmation. If you've edited
a copy, CardMirror confirms before overwriting your changes; if the source
heading has been *emptied*, a refresh keeps your cached copy rather than blanking
it.

**The glyph menu.** A **linked copy** offers Open source file (or Go to source
section, for an in-document copy) · Refresh from source · Re-pick source (file
copies) · Unlink (keep the content as ordinary cards) · Delete. A **live view**
offers Go to source section · Re-pick source · Unlink (freezes the current view
into editable cards and stops tracking) · Delete.

**Nesting.** A linked copy can contain a live view (a static copy with a live
window inside it — that's fine). Live views can even be nested and CardMirror
resolves them recursively; if a view points back at itself through a chain, the
cycle is detected and left out with a small notice.

**Word (`.docx`) flattens everything.** Live views and linked copies only stay
connected in CardMirror's own `.cmir` format. **Saving to Word flattens every
view and copy to plain cards and drops the link** — the content stays, but it
stops being connected, and re-opening that `.docx` won't bring the links back.
CardMirror warns you before any `.docx` save that would do this — including
when you save while closing a document. Autosave for such a file pauses
(its button's tooltip says so), and a notice tells you the first time. Keep the working copy as `.cmir` if
you want them live; export to `.docx` only for a hand-off.

---

## 11. Comments and notes

Toggle the **comments column** on the right with the Comments button. It
holds four kinds of entity, each pinned beside the text it refers to:

Keeping the comments column open slightly degrades editor performance
(its cards reposition as you scroll and edit). If a large file feels
sluggish, hiding it may help.

| Entity | Travels in the shared file? | What it's for |
|--------|-----------------------------|----------------|
| **Comment** | Yes (standard Word comment) | Feedback others should see |
| **AI note** | No, unless you opt in | Answers from Ask AI |
| **Private note** | No, unless you opt in | Your own annotations |
| **Flashcard** | No, never | Study material (see [Learn](#12-learn-spaced-repetition-flashcards)) |

- **Add a comment** to a selection from the comments cluster; comments
  are threads — others can reply.
- **Add a note (Mod-Shift-N)** for a private annotation. Notes are green
  throughout — chip, in-text highlight, card accent — and behave like
  comments (a root message plus replies) but stay on your machine.
- **Edit in place** — hover a comment, reply, or note and a pencil
  appears; Enter saves, Esc cancels. Typing boxes start one line tall
  and grow as you type (up to a few lines, then they scroll).
- **Resolve** — the check on a comment's header marks the thread
  handled: the card dims, and the state travels with the file (it's
  Word's own resolve, so threads you resolve here show resolved in
  Word and vice versa). Click again to reopen. It works on collapsed
  cards too, so acknowledging feedback never takes more than one
  click.
- **👍** — the thumbs-up beside the reply box posts a one-click 👍
  reply: a fast "seen it" that needs no typing and travels everywhere
  a normal reply does.
- **Copied text brings its comments along.** Copy a commented span and
  paste it — in another document, another window, or the same one —
  and the comment comes with it. Pasting where the comment already
  exists duplicates it (Word's behavior), so each pasted copy has its
  own thread. The same holds for every other way of copying content
  (Alt-drag, nav-pane copies, the dropzone): each copy gets its own
  comment, and a comment's range only ever grows by typing inside it.
  If commented content arrives where its comment can't follow — a card
  sent from another machine — the stray highlight is dropped rather
  than shown empty.
- Click a note's or comment's colored text to jump to its card.
- **Annotate a picture, too.** Comments, notes, and Ask AI all work on a
  selected image — or on a span of text that includes images, not just
  plain text. They re-anchor by content when the document changes, the
  same as text annotations, and a comment on an image is preserved when
  you save to Word.

**Privacy.** Private notes, AI notes, and flashcards live in your local
layer and **do not** get written into the `.docx`/`.cmir` you share — so
your study material and private thoughts don't leak to opponents. If you
*want* to include them (say, sharing notes with a partner), the **Save As**
dialog has opt-in checkboxes (off by default) to write private notes
and/or AI comments into the saved file as real Word comments. Flashcards
never travel.

A comment or note whose anchor text was edited away by someone else moves
to an **Unanchored** section at the bottom of the column, with a
**Re-ground** button: select text and re-attach it.

---

## 12. Learn: spaced-repetition flashcards

CardMirror can turn your evidence into spaced-repetition flashcards, so
you can study your files. 

The cards live **only on your machine** and never travel with a shared
file — your study material stays yours. (The design and the research
behind it are written up in the project's ARCHITECTURE doc.) On the
desktop they are one file, `learn-store.json`, in CardMirror's data
folder, shared by every window you have open; CardMirror keeps a backup
of it once a day for two weeks in a `learn-store-backups` folder beside
it, so a lost card can be recovered from yesterday's copy. In the
browser they live in the site's local storage.

### Making a card

Select some text and run **Create Flashcard** (in the comments cluster).
You can make two kinds:

- **Question and answer** — write a question and its answer.
- **Cloze deletion** — hide a word or phrase in the selected sentence;
  reviewing asks you to recall the hidden part.

The card is **anchored** to the text you selected, and shows up in the
comments column beside it.

### Reviewing

The **Home screen's Learn section** shows what's due and runs your
reviews. In a session, you see the front of each card, reveal the answer,
and grade yourself **remembered** or **forgotten**. Remembered cards move
out along an expanding schedule; a forgotten card is shown again later in
the **same session** before you finish — a retry step that measurably
improves recall.

You can review everything due, or scope a session to a single file or
deck.

### Managing cards

Open **Manage Flashcards** from its button in the ribbon's comments
cluster (next to Create Flashcard). It lists your cards grouped by file,
where you can edit, suspend, or delete them. If a card's anchor text
changes or its file moves, the card becomes **unanchored** — it keeps its
schedule, and you can **re-ground** it by selecting text again, or link
it to a different file.

The button shows a small **red dot** when one or more cards are due for
review today — a nudge to start a session. If you'd rather not be nudged,
turn it off under Settings → Appearance → **Flashcards-due dot**.

---

## 13. AI features

A handful of features call a large language model. They're **off by
default** and require a key. Three providers are supported, chosen under
**Settings → Comments & AI → AI provider**: **Anthropic** (the default —
CardMirror talks straight to Anthropic's Claude, and picks a current model
automatically), **OpenRouter** (one account that can route to many
models, including Claude), and **Google Gemini** **(fork)**.

### Setup (Anthropic, the default)

You need an Anthropic API key — a personal access code that lets
CardMirror talk to Claude on your behalf. It's separate from a Claude.ai
chat account, and there's no free API tier, so expect to put in a small
amount of credit. If you've never made one, here's the whole process:

1. Go to [console.anthropic.com](https://console.anthropic.com/) and
   **sign up** (or sign in — a Claude.ai login works, but the console
   account and its billing are separate from any chat subscription).
2. Add credit: find **Billing** (or **Plans & billing**) in the console
   and buy the minimum credit — a few dollars goes a very long way; a
   typical CardMirror AI action costs a fraction of a cent, so $5 can
   last a season. Without credit, requests are refused.
3. Open the **API keys** page, click **Create key**, give it any name
   (e.g. "CardMirror"), and **copy it immediately** — the full key
   (it starts with `sk-ant-`) is shown only once. If you lose it, just
   delete that key and create a new one.
4. In CardMirror, open **Settings → Comments & AI**, turn **AI
   features** on, and paste the key into the **Anthropic API key**
   field.

Treat the key like a password: anyone who has it can spend your
credit. Don't share it, don't paste it into documents you send.

### Setup (OpenRouter)

If you'd rather use [OpenRouter](https://openrouter.ai/) — say, you
already have an account there, or you want a non-Claude model — set **AI
provider** to **OpenRouter**, paste your key (from openrouter.ai →
**Keys**) into the **OpenRouter API key** field, and fill in the
**OpenRouter model** field with a model id from their catalog (for
example `anthropic/claude-sonnet-4.6`). The model field is **required**:
there is no built-in default, and AI features won't run until it's set.
Two things to know:

- CardMirror's prompts are written and tested against Claude. Other
  models generally work, but cite formatting, text repair, and table
  extraction are tuned for Claude — an `anthropic/…` model id is the
  safe choice.
- OpenRouter is a routing service: it forwards each request to the
  company that serves the model you picked. Free-tier models on
  OpenRouter may allow their operators to train on your prompts — avoid
  them for evidence you care about (see the privacy policy).

### Setup (Google Gemini)

**(fork)** To use Google's Gemini models, set **AI provider** to **Google
Gemini**, create an API key in Google AI Studio,
and paste it into the **Gemini API key** field. CardMirror uses
`gemini-2.5-flash` unless you enter a different model id (for example
`gemini-2.5-pro`) in **Gemini model (advanced)**; a malformed entry is
ignored. As with OpenRouter, CardMirror's prompts are tuned for Claude, so
results from other models can differ.

### Keys and privacy

Whichever provider you pick, the key is stored locally and sent directly
to that provider when you trigger a feature — it doesn't pass through
any CardMirror server. API keys are also stripped from settings exports,
so sharing a settings file never shares a key. With AI off, every AI
control is hidden, and AI features gray out cleanly when you're offline.

### What AI can do

| Feature | How to run it | What it does |
|---------|---------------|--------------|
| **Format Cite** | Mod-Shift-X on a selection | Turns a pasted citation or URL into a properly styled cite, with the cite mark on the author and date. |
| **Reformat Every Cite** | Search Everything → "reformat all cites" (unbound; assign a key in Settings → Keyboard) | Runs **Format Cite** over every cite in the open document, one at a time. Because that is one model request per cite, a confirmation first tells you how many requests it will make, and the pass never makes more than that — cites pasted in mid-run are left for a second pass. Each cite is its own undo step, **Esc** stops the pass after the cite in flight, and a summary reports how many were reformatted, failed, or were left unstyled. Three failures in a row (a rejected key, an exhausted quota) end the run instead of repeating the same failure on every remaining cite. One document can only have one pass running at a time, but in three-pane mode each pane can run its own, and **Esc** then stops the pass in the pane you are working in. |
| **Repair Text** | Mod-Shift-R on a selection | Fixes OCR / PDF extraction errors (dropped ligatures, `rn`/`m`, mid-word hyphenation, run-together words) without changing the wording. Corrections apply in place, one at a time with a highlight; the whole repair is a single undo. |
| **Repair Formatting** | Mod-Alt-R on a selection | Normalizes an imported card's formatting to Verbatim's four-layer scheme (underline / emphasis / highlighting / background color) — fixing bold or italics standing in for emphasis, direct underlining, bold-underline, and underlining lost to an unsupported style. It never changes your text. |
| **Translate** | Mod-Shift-T on a selection | Translates the selection and copies it to the clipboard, leaving your document unchanged. Uses your AI provider when AI is on; otherwise falls back to a free, keyless backend, so it works even with AI off. |
| **Ask AI about selection** | Mod-Shift-Q on a selection | Asks Claude a question about the selection — including any images in it (up to five pictures are sent to the model), with the surrounding card as context; the answer lands as an AI note. Works on a selected image on its own, too ("what does this chart show?"). Or type **@AI** in any comment or note — including its first message — to summon the AI right there; once a thread has an AI reply, further replies continue the conversation. |
| **Cross-Ex Practice** | Target button in the comments cluster | Writes the questions an opponent would ask about your highlighted cards, with their likely answer and a follow-up to press; builds a trap drill that grades your answers. See below. |
| **Card Credibility** | Shield button in the comments cluster | Scores every card 0–10 from its tag and cite alone, with a reason and, for weak cards, a cross-ex attack; **Deeper analysis** opens a conversation about one card. See below. |
| **Generate alt text** | Right-click an image | Writes an alt-text description and inserts it under the image; offers to keep or regenerate if the image already has alt text. |
| **Generate table from image** | Right-click an image | Extracts a real, editable table from a picture of one. |
| **Draft a flashcard** | From Create Flashcard | Drafts a question/answer or cloze from the selection. |

The cite-formatting prompt can be saved as up to ten named **presets**
(Settings → Comments & AI → *AI cite-creator prompt*): one for law
reviews, one for news, one for a teammate's house style. Switch with
the picker there, or bind the *AI Cite Creator: Use Prompt Preset 1…10*
commands (unbound by default; *Use Built-in Prompt* returns to the
default). Format Cite and Reformat Every Cite both use whichever preset
is in use. A prompt you had customized before presets existed is kept
as a preset named "My prompt".

### Cross-Ex Practice and Card Credibility

Two side panels sit with the comments buttons once AI is on (the target and shield buttons; also in Search Everything as **Cross-Ex Practice (AI)** and **Card Credibility (AI)**, unbound by default). Opening one closes the other. Replies stream in as the AI writes them (comment replies, Cross-Ex, Credibility and Deeper analysis), so you can start reading before it finishes; Cross-Ex and Credibility text can use **bold** and *italic*. If a reply is cut off by the output limit, CardMirror retries once with a bigger budget, and keeps every complete item it already received; raise **Max output tokens** in Settings → Comments & AI if it keeps happening.

**(Fork) Just some cards.** Both panels can work on part of the document. In the toolbar's **Card** menu, the **AI** section runs **Cross-Ex Practice (AI)** or **Card Credibility (AI)** on the card at your cursor (or every card your selection touches). Right-click a pocket, hat or block in the outline, go to **Card**, and the same rows cover every card under that heading. The panel then says which cards it is about, reads only those, and has a **Whole document** button to go back. Results for a pick are saved separately from the whole-document results.

**Cross-Ex Practice** writes 3 to 6 questions an opponent would ask about your cards. It reads the whole document in order: your headings (pocket, hat, block), **analytics** and other written text, and each card's tag and full cite plus its **highlighted** text (the text you read aloud). Unhighlighted card text is never sent. A file of analytics and headings with no highlighted cards works too. If the file is clearly Aff and Neg, questions sit under blue Aff and red Neg headers; a thin side gets fewer questions.

- A question that targets a card names it ("Your Brady 25 evidence…") and shows a **clickable cite** that scrolls to the card.
- **Show answer** reveals the answer an opponent would likely give (hidden so you can try first). **Press next** is the best follow-up to run after it.
- **3 more like this** writes three new questions on the same line of attack, inserted under the seed.
- **Build trap drill** gives three setup questions where a careless answer walks into a follow-up. Type your answer, **Check my answer** returns *Avoided*, *Fell* or *Partially safe* with feedback, then shows the ideal answer.
- Under about 120 highlighted words (or a document under about 400 words) an amber notice warns you the questions may be few or shallow. A very large document asks before anything is trimmed (highlighted text is capped at 40,000 characters).
- Questions and traps are saved per document and survive restarts; **Regenerate** replaces them (and clears the drill). The trap drill is graded on the cheaper model tier; questions and scoring use your regular model.

**Card Credibility** (the shield) scores every card from its **tag and cite only**; the AI never reads the card body. Each card gets an overall score 0–10, coloured by verdict (Strong 8–10 blue, Solid 6–7 green, Shaky 4–5 amber, Weak 0–3 red), four bars (author, recency, source, tag fit), a reason of up to 20 words, and **Jump to card**. Shaky and Weak cards also get a red **Press**, the sharpest cross-ex attack on that card's credibility. Recency only goes down when something relevant has changed since the piece was written: an old card making a theoretical argument that still holds scores fine, but theory resting on the 1990s economy does not. The header shows the card count and average. Cards with no cite are skipped, and a card the AI skips is left out (never a made-up 0): the panel says "N of M cards scored. Re-score to try again." Results are cached per document and cost nothing to reopen; changing tags or adding or removing cards clears them. **Re-score** always makes fresh AI calls. Scoring never uses the cheapest model tier.

**Deeper analysis** (in an expanded Credibility row) opens that card full screen: the card on the left with its sub-scores, a conversation on the right. It asks the AI why it scored the card that way, this time with the whole card and a policy debate reference in front of it, and the answer comes back organized with headings, bold and lists. Type a follow-up in the box at the bottom (Enter sends, Shift+Enter for a new line). The conversation is saved for that card; **New conversation** starts over, **Jump to card** closes it and scrolls to the card, and Esc goes back to the scores.

You can set the author name AI notes are attributed under, customize
the cite-formatting prompt, and — on the Anthropic provider — point AI
at a specific Claude model (**AI model (advanced)** — leave blank to use
the model built into your release) in Settings → Comments & AI. If a
model is ever retired, AI features show a message telling you to update
CardMirror or set a newer model id there. On OpenRouter, the model is
whatever the **OpenRouter model** field says; on Gemini, the **Gemini
model** field. **Max output tokens** caps
how long AI replies can run (every provider); if you use a reasoning
model, raise it — hidden thinking spends from the same budget, and too
low a cap can cut the answer off.

You can keep working while an AI action runs, and you can run more than one
at once — they don't trip over each other. Each action reserves the stretch
of text it's working on: edits you make elsewhere (or another AI action's
edits) move its target along so the result still lands in the right place.
While an action is working on a stretch, that stretch is locked — typing
into it does nothing and the locked text flashes — but the rest of the
document stays editable. Starting a second action on text another action is
already working on just asks you to try again in a moment.

### Repair Text

Select text pulled from a PDF or OCR and press **Mod-Shift-R** to clean up
extraction artifacts — dropped ligatures (`signicant` → significant),
`rn`/`m` mix-ups, words split across a line with a hyphen (`re-` / `search`
→ research, rejoining the break), run-together words, and stray
spaces/punctuation. It's deliberately conservative: it only touches clear
extraction errors and never rewrites your wording. The AI returns just the
specific fixes (not a rewrite), which apply directly in your document —
each correction appears one at a time with a brief highlight, and the
entire repair undoes in a single step. Requires AI features.

### Repair Formatting

Select body text and press **Mod-Alt-R** to normalize a card's formatting
to Verbatim's four-layer scheme: **underline** for the broad pass,
**emphasis** for what stands out within it, **highlighting** for what's
read aloud, and **background color** to set off some of that highlighting.
It fixes
the classic ways an imported card breaks down — bold or italics standing
in for emphasis, direct underlining used instead of the named underline
style, bold-underline used for all underlining, and underlining destroyed
by an unsupported style (recoverable from the font size). Bold and italics
are left alone where they're a deliberate extra layer or reproduce the
source (book titles, foreign terms).

The model **never touches your text**: it returns a mapping from each
formatting pattern to what that pattern should become, and the editor
applies it. It works on one card at a time, on body paragraphs only —
never tags, cites, or headings — leaves your colors and font sizes
untouched, and is a single undo. Requires AI features.

### Translate

Select text and press **Mod-Shift-T** to translate it and copy the result
to the clipboard (your document isn't changed — paste the translation
where you want it). Configure it under Settings → Editing → **Translation**:

- **Backend** — **MyMemory** (free, needs no key, and works even with AI
  features off; add your email to raise its daily limit), **AI provider**
  (used when AI features are on; highest quality — it translates through
  whichever provider you picked under Comments & AI, Anthropic or
  OpenRouter), or **Google Cloud Translation** (paste a Google API key).
  The default, *Automatic*, uses the AI backend when AI is on and
  MyMemory otherwise.
- **Languages** — the source auto-detects; the target defaults to English
  and is configurable.
- **Marker** — by default a `[TRANSLATION BY …]` line is placed above the
  translation on the clipboard, naming the engine (the Claude model for
  Anthropic, OPENROUTER, MYMEMORY, or GOOGLE TRANSLATE). It uses the same
  delimiter as "Condense with warning" and is protected from Shrink. Turn
  it off in the same settings group.

A note on AI translation (either provider): the prompt directs the model
to preserve the original meaning above all, but its output isn't
deterministic —
re-running can reword slightly. Keep that in mind in leagues or circuits
where translated evidence needs a paper trail or reproducibility.

### Clod mode

A bit of fun, off by default (Settings → Comments & AI → **Enable Clod
mode**). While the AI is composing a reply, the
"Thinking…" placeholder is replaced by a friendlier persona — "Clod" —
who cycles through time-of-day activities like "Clod is making toast…" or
"Clod is reading by candlelight…". The persona's name, pronouns, and
activity lists are all customizable.

---

## 14. Send to Verbatim Flow

**(Windows only. Experimental.)** With Excel open and a workbook whose name
contains "Flow", CardMirror can push your work straight into Verbatim
Flow. Commands send the selected tags, cites, or text into Flow's current
column, pull the selected Flow cells back into your document, or open a new
Flow from the Verbatim template. They drive Excel directly and need no
changes to Verbatim Flow itself.

The **Send Headings to Flow** variants send only the heading-level labels
— and from a cite line, only the marked citation (the same short cite the
navigation pane previews), not the whole bibliographic paragraph.

**Keeping the connection warm.** The first time you use a Flow command in a
session, CardMirror opens a background connection to Excel and keeps it
open, so every send and pull after that is near-instant instead of pausing
a second or more to reconnect. If you'd rather not wait on that first send
mid-round, warm the connection ahead of time with the **Start Flow
Connection** command, or turn on **"Keep a Verbatim Flow connection warm"**
at the bottom of Settings → **Plugins** to open it automatically the moment
CardMirror launches (it works regardless of the Enable plugins switch). The
connection closes when you quit.

These commands aren't on the ribbon and have no default shortcuts — find
them in the command palette, or bind keys to them under **Settings →
Keyboard shortcuts**. They appear only on Windows.

---

## 15. Voice control

> **Experimental — and, as of 1.18.0, commands are still unreliable.** Dictation works
> well. The single-word commands do not yet: the recognizer decodes an open
> vocabulary, so a one-word utterance often comes back as some other word
> and nothing fires. Calibration helps only a little. A keyword-spotting pass
> for the command channel is planned for a coming release; until then, treat
> the commands as a preview and the dictation key as the working part.

**(Desktop only.)** Voice control lets you work a document with your
voice and a mouse: point with the mouse, say what to do. It was built for
people with RSI and similar strain injuries, where sustained typing is
what hurts and occasional pointing is fine. Recognition runs **entirely on
your own machine** — no audio ever leaves it, with or without a network
connection — except for the optional AI cleanup described below, which
sends text, never audio.

The speech engine and its recognition model are a **one-time download of
about 650 MB** (10 MB of engine, 640 MB of model), not part of the
installer, so the app stays small for the many people who never use voice.
The first time you turn voice on, CardMirror asks to download them and
tells you when they're ready. If you'll be somewhere without a connection,
download it ahead of time under **Settings → Accessibility → Voice
recognition model**.

### Turning it on

**Alt-Shift-V** (Option-Shift-V on a Mac; rebindable) turns the microphone on. A
**status pill** appears at the bottom right showing whether CardMirror is
listening, the current **mode** as a labeled badge (command / dictating /
asleep), the armed **pen**, what it last heard, and a live input meter.
Click the pill for a menu: pick a microphone, calibrate, or stop.

While voice is on, CardMirror is always listening for **command words** —
there is no wake word and no key to hold. To park the mic without ending
the session, say **`sleep`** and **`wake`** to resume; it also
**auto-sleeps** after a stretch of silence (configurable) so a forgotten
session doesn't transcribe the room.

### Commands

Fourteen words. A command fires only when the word is the whole thing you
said — "line" fires, "the line of argument" does not — so ordinary
conversation doesn't trigger anything. Select with the mouse first when a
command needs a span.

| Say | Does |
|---|---|
| **line** | underline the selection — or, with nothing selected, arm the underline pen for your next dictation (say it again to disarm) |
| **box** | emphasis, the same way |
| **glow** | highlight in the ribbon's current color, the same way |
| **bare** | clear underline, emphasis and highlight from the selection; with nothing selected, disarm the pen |
| **shrink** | Shrink Card Text |
| **condense** | Condense |
| **chunk** | Select Current Heading |
| **ship** | Send to Speech (At End) |
| **return** | Enter — a new paragraph at the cursor, following the same rules as the key (a styled paragraph after a heading if you have one set) |
| **tag** | apply the Tag style to the selection or the current paragraph |
| **cite** | apply the Cite style to the selection |
| **card** | insert a new card after the current one and land in its tag |
| **delete** | delete the selection |
| **undo** | undo, exactly like Ctrl-Z |

Every voice action is a single undo step, so a spoken `undo` and Ctrl-Z
always agree.

### Dictation

Dictation uses a **dictation key** (default **Alt-Shift-Space** — Option-Shift-Space
on a Mac — changeable under Settings → Accessibility → Dictation key). Hold it,
speak, release: the words land at the cursor. A foot pedal that acts as a
keyboard key works the same way. While the key is held, command words are
ignored — say "delete the paragraph" in a dictation and it types. With text
selected, dictating replaces it. Text lands at each pause, so a long passage
appears sentence by sentence rather than all at once when you let go. Say
**"new paragraph"** (or "new line") inside a dictation to break the paragraph
there; the next sentence starts capitalized and any armed pen carries over.

If holding a key is not an option — a mouse macro that can only send a
keystroke, or a hand that cannot hold — turn on **Press to start and stop
dictation** in the same settings section. One press starts, the next press
stops, and a run of silence stops it too (**Stop dictation after silence**,
default six seconds), so a session you forgot about never transcribes the
room. The pill plays the same sound either way when the mic goes back to
listening for commands.

Dictated text goes through the same autocorrect rules as typing, so `---`
becomes an em dash and your expansions fire. Spoken punctuation works
(`period`, `comma`, `question mark`, quotes), a configurable **dash** word,
and sentences are capitalized for you. If a pen is armed (say `line` with
nothing selected), the dictated words are underlined as they land.

**AI cleanup.** With an AI key configured (Settings → Comments & AI), a
short cleanup pass runs before dictated text lands: it resolves
mid-sentence self-corrections ("actually, make that…"), drops fillers,
adds punctuation, and spells names to match the document. Only the
transcript and a little nearby text are sent — never audio. Turn it off
under Accessibility → Clean up dictation with AI; the raw transcript lands
instead. It is off in CardMirror Lite.

### Calibrate to your voice

Voices, accents and headsets vary. **Calibrate** (from the pill menu, the
command bar, or Settings → Accessibility) takes about a minute: say each
command word a couple of times through the microphone you use, and, if you
whisper in quiet rooms, once more whispered. Whatever the recognizer hears
becomes your own spelling of each word, so commands fire for your voice
specifically. Profiles are saved per microphone. Run it again after a new
headset.

**Microphone tips.** The closer the mic, the quieter you can speak — a
headset or a mic within a couple of inches lets you whisper commands at a
shared table. Wireless earbuds tend to compress audio and add delay;
prefer a wired headset or the laptop mic up close.

### Options

Voice settings live under **Settings → Accessibility**: microphone,
auto-sleep, the dictated dash, the hold-to-dictate key, AI cleanup,
calibration, and the model download.

---

## 16. Saving and file formats

### Opening files

Open a working file with **File → Open**, or from the Home screen's recents.
**(fork)** If a recent file has moved or been deleted, CardMirror offers
**Locate…** to find it or **Remove from Recents**, instead of dropping it.
A recently closed three-pane workspace also appears in the Recent list (see
[Multiple workspaces](#multiple-workspaces)). **(fork)** Closing a window
also puts each of its saved documents at the top of the Recent list, so a
window that held a single document is not lost; only a window with two or
more documents gets the grouped workspace entry. On
desktop you can also **drag a `.docx`, `.cmir`, or `.cmir-journal`** from your
file manager onto any CardMirror window — the editor, the navigation pane, or the
home screen — to open it, exactly like File → Open (including the unsaved-changes
prompt, and focusing a copy that's already open). Other file types are ignored,
and dragging cards around inside the editor is unaffected.

**Opening several files at once.** On the desktop app the Open dialog
takes a multi-selection (Shift-click or Mod-click). In the three-pane workspace you
pick one slot for the whole batch, and every file lands in that slot's stack,
so **Ctrl-Tab** cycles through them; a slot's own Open button does the same
without asking. In one-window-per-document mode each file gets its own window.

**Reopening your last set of documents.** On the desktop app, CardMirror
remembers which windows you had open when you last quit and lists them on the Home screen under
**Last workspace**, one row per window, in the order you opened them. A row is
titled with the window's name (**Name This Window…**, from the ribbon's
right-click menu), or "3 docs" when the window has no name, and the documents
in that window are listed under it, slightly indented. Every window starts
ticked; untick the ones you don't want, then press **Open** (it says how many,
for example "Open 2 windows") to reopen the ticked windows. A three-pane window
comes back with each document in the pane it was in, in a window of its own
(or in the current window when it is empty); in single-document mode each
document gets its own window. The ticks are for the current visit to the Home
screen: a new set of windows starts all ticked again.

CardMirror never reopens documents behind your back: a launch with no file
lands on the Home screen, where the list is waiting, and nothing opens until
you say so.

Close every document (or its window) before you quit and there's nothing to
offer, so the section disappears — a clean quit means a clean start. A visit
where you never opened a document at all (you launched, glanced at the Home
screen and quit, or restarted to update) doesn't count: the list stays on offer.
It keeps every window of a big session, up to 120 documents, and every window
that was open when you quit appears, each as its own row.

**Saving a layout.** To keep a particular arrangement for good, right-click the
ribbon and choose **Save Current Layout** (also a command: *Save Current
Layout*, or search "save workspace"). It remembers **every window open right
now**, not just the one you clicked in: each window with its name, its mode, and
its documents in their panes. The Home screen then lists it, always, under **Last
workspace** as **Saved layout**, with the same tick boxes and **Open** button.
Quitting, closing everything, or a new session never changes or removes it; saving again
replaces it, and its own **Forget** drops it. **Reopen Last Workspace** restores the last
workspace as before, without going via the Home screen.
Documents that have never been saved aren't included — there's no file to
reopen — and one that has moved or been deleted is skipped with a note.

**Password-protected Word files.** If you open a `.docx` that Word encrypted
with a password, CardMirror asks for the password and opens it. Saving writes
a normal, unencrypted file — CardMirror doesn't re-apply the password. (Only
the modern Word encryption is supported; a file from very old Office versions
will ask you to re-save it in a current Word first.)

**Reloading from disk.** **(Fork)** The **Reload From Disk** command
(**Mod-R**, or the command bar) replaces the document with what's saved in
its file, for any saved file, and a toast confirms it. The outline keeps
which headings were open, and you stay where you were in the document: your
caret or selection and the line you were reading come back (if the file changed
in the meantime, a place inside a changed card stays inside that card). If the document has unsaved edits it asks before
discarding them; a document that hosts a co-editing session can't be
reloaded until the session ends; an unsaved document has no file to reload.
There's no button for it, on purpose. In three-pane mode it only touches the
focused document: it stays in the same spot in its pane, and an expanded pane
stays expanded and hidden panes stay hidden. If the file can't be read (moved
or deleted), a red notice appears in the status bar, the same one a failed
autosave leaves. *(Desktop only.)*

**Finding a file on disk.** The **Open Containing Folder** command
(desktop; command bar — try "reveal in finder" — or a custom ribbon
button / shortcut) opens your file manager with the current document
highlighted in its folder. In the multi-doc workspace it acts on the
focused document.

### Two formats

- **`.cmir`** — CardMirror's native format. Lossless, and required for
  crash recovery. Use it for your working files. Files are
  saved compressed (roughly 10× smaller than before) and open just as fast;
  any older uncompressed file shrinks automatically the next time you save
  it — no action needed.
- **`.docx`** — Word/Verbatim format. Use it to share. CardMirror writes
  docx that's indistinguishable from Verbatim's own output; some
  CardMirror-only extras (private notes, AI notes, flashcards) are left
  out unless you opt in, and [live views and linked copies](#10-live-views-and-linked-copies) flatten
  to plain cards (their links don't survive Word).

### Cleaning .docx styles ("stylepox")

As cards get copied between documents, junk styles
hitchhike along — files end up with hundreds or thousands of redundant,
malformed styles that bloat the file, slow Word to a crawl, can break
Verbatim's macros, and eventually hit Word's hard cap of 4,085 styles.
**Clean**, on the Home screen, cures this. For each document it:

- removes the junk styles, keeping only the standard Verbatim set;
- converts stray direct formatting (manual bold / underline / highlight) back
  into the right styles;
- restores Verbatim's style names and aliases so macros work; and
- strips hyperlinks and other invisible cruft.

**On the web**, Clean does one file at a time: pick a `.docx` and it saves a
`cleaned_` copy (a spinner runs while it works, then you choose where to save).
The rest of this section — cleaning a whole folder, the destination and filename
options, and the protected-styles list — is **desktop only**.

Point it at a single file or a whole folder (it recurses) and a destination —
or leave the destination blank to write each cleaned copy next to its original.
A progress bar tracks the current file.

By default Clean prepends **`cleaned_`** to every output filename, so it always
writes new files and never touches your originals. Turn off **"Prepend
'cleaned_' to output filenames"** to save with the original names instead. If you
do that *and* the destination is the originals' own folder, Clean **overwrites
them in place** — which can't be undone and can occasionally destroy some
formatting, so it makes you confirm by typing "I accept the risk" before it runs.
Prepending, or saving to a different folder, leaves your originals untouched.

The **gear** opens **Protected styles** — a list of styles Clean must never
remove or reassign (matched by name, case-insensitively; their dependencies
are kept too). Add them by name, or upload a template `.docx` and pick from
its styles.

This is the same idea as the **"Curing Stylepox"** cleaner described on
[Debate Decoded](https://debate-decoded.ghost.io/leveling-up-your-debate-software-3-curing-stylepox/),
but it runs entirely inside CardMirror. It's **much faster** and has **much
better handling of old files**. It recognizes the common pre-Verbatim style
conventions
(`Tags` / `Cards` / `Cites` / `Block Headings`, `Author-Date`, `Debate
Underline`, …) and rebuilds them into the modern Verbatim structure, injects
the standard styles when a document is missing them, and repairs `!!`-marked
style names that older cleaners choke on — so it handles **many** old files
cleanly, though not every one (unusual or one-off style schemes may still not
be fully understood). The same applies when you simply **open** an old `.docx`
in CardMirror: for files it recognizes, it reconstructs the cards, tags, cites,
and headings instead of importing flat text.

### Comparing two documents

**(fork)** **Compare documents**, the third card in the Home screen's top row
(after New document and Open), shows how two documents differ:
this season's file against last season's, your partner's edit against
yours, or a file before and after cutting.

1. Click **Compare documents** (or press **3** on the Home screen), then
   **Choose…** a `.cmir` or `.docx` file for **First document** and
   **Second document**. The picker lets you select two files at once to fill
   both rows.
2. Click **Compare**. The comparison opens full-screen: the first file on
   the left, the second on the right, line by line, like a code diff.
   Lines only in the first file are red, lines only in the second are
   green, and unchanged lines are plain. When a line was edited rather
   than replaced, its old and new versions sit side by side and the
   words that changed are marked: struck through on the left, underlined
   on the right, each in a stronger shade. The top bar counts the changed
   lines (for example "+12 −4 lines changed").
3. Each side has its own **outline** of that file's headings. Click one to
   jump to it in the comparison. A heading greyed out in the outline has
   no matching line to jump to. The two outlines move as one: folding a
   heading, or choosing a depth with the level buttons, does the same to the
   matching heading on the other side, and as you scroll, the heading you are
   at (about a third of the way down) is lit in both, like the outline in a
   document you are editing.

**Compare different files** returns to the file picker; **Close** (or
**Esc**) returns to the Home screen. The comparison is text only — formatting such as highlighting
and underlining isn't compared — and it's read-only: neither file is opened
for editing or changed. While it is open the window is named **Compare
documents** (not the blank document underneath), and files you open meanwhile
open in a new window rather than into it. If you open a file that Compare has up,
it opens in an editor of its own and a notice says **“name” is also open in Compare
documents in another window**, with a **Go to Compare** button. There is no size limit; two very long files that
differ almost everywhere take a few seconds. On a
narrow window the outlines hide and each changed line stacks its two
versions.

### Saving

- **Save (Mod-S)** / **Save As… (Mod-Shift-S)**.
- **Autosave** is a toggle in the ribbon that applies to both `.cmir`
  and `.docx` files. The button shows whether autosave is actually
  protecting the current doc: a **solid filled** button means it's
  saving; a **hollow button with a dashed outline** means it's on but
  not firing (the doc hasn't been saved once yet, or — `.docx` only —
  it currently holds a live view or linked copy, which Word can't
  represent; autosave pauses rather than silently flattening them, and
  picks back up once you save manually or they're gone); a **red
  button with a solid outline** means the last autosave FAILED and your
  latest changes are not on disk — hover over it for the reason.
  **(Desktop only.)**
- **(fork)** Autosave is **on by default**. Turn it off for a document with
  the toggle; CardMirror remembers the documents you've turned it off for.
  In the three-pane workspace, each pane's title chip has its own Save and
  Autosave buttons (see [Working with slots](#working-with-slots)), and the
  Save button flashes when an autosave lands. If an autosave fails because
  the file is gone, the notice has a **Save As…** button.
- **(fork)** **Rename a document** by double-clicking its name — see
  [Naming windows and renaming documents](#naming-windows-and-renaming-documents).
- **If a file (or its folder) gets renamed, moved, or deleted** while the
  document is open (say, someone reorganizes a shared Dropbox), the next
  save can't find the old location. CardMirror will tell you what happened
  and offer **Save As…** so you can put the document somewhere new —
  nothing is lost, and the app never silently recreates a file at the old
  location. The Save As dialog opens as close to the old location as still
  exists, so the file's new home is usually a click away.
- **If the file changes on disk while it's open** — edited on another
  device, by another program, or replaced by a sync service — **and you
  have no unsaved edits, the new version simply appears** **(fork)**.
  Your cursor, scroll position and undo history stay where they are, and
  nothing is written back. It waits while read mode or the timer pop-out
  is on, and never touches a document in a co-editing session or one
  holding live views or linked copies. Turn it off with **Settings →
  General → Show changes saved by someone else**. If you *do* have
  unsaved edits, Save asks before replacing the file: **Overwrite** (keep
  this window's version), **Save As…** (keep both), or cancel. Autosave
  never overwrites a file that changed underneath it; it pauses and tells
  you to use Save to review, and the amber **Changed on disk** pill offers
  the same choices. **(Desktop only.)**
- **Drag the file out of the app, or copy its path (desktop).** The **file
  badge** at the bottom of the document stands for its file: a cloud-provider
  icon when it lives in Dropbox, OneDrive, Google Drive or iCloud, a **computer
  icon** when it's only on this computer. Drag it into Slack, Mail, Teams,
  Finder or Explorer to share the file itself, click it to show the file in its
  folder, or right-click it for **Copy file path** (and **Show in folder**). For
  a file in a synced folder the menu also has **Copy Dropbox file path** (or
  OneDrive, Google Drive, iCloud Drive), which copies the path as the service
  writes it — inside the sync folder, like `/Neg files/1NC.docx`, without the
  `/Users/you/Dropbox` part. The badge's menu is the only place to copy a path.
  Dragging the blue document bar out of the window shares the file the same
  way. It's absent until
  the document has been saved, since what travels is the file on disk (save
  first to include your latest edits). In the three-pane workspace each pane
  has its own badge.

- **Saved Word files carry an invisible CardMirror marker.** A .docx
  saved here names CardMirror and its version in the file's standard
  application properties (the same place Word names itself), next to
  the document id CardMirror already kept there. Nothing shows in the
  document, and it changes nothing about how the file opens in Word or
  anywhere else.
- **Drag the file out of the title bar (macOS desktop).** Once a document
  has been saved, the window's title bar carries its file icon, as in Word
  or Pages: hover over the title to reveal it, then drag it into Slack,
  Mail, Finder, or any other app to share the file itself. The file is
  whatever is on disk, so save first to include your latest edits.
  Cmd-click the title to see the folder it lives in. In the multi-doc
  workspace the icon follows the focused document.

### Save As

**(fork)** The Save As dialog (Mod-Shift-S) is a set of choices you make
first; nothing is saved until you click **Save As** (or press **Enter**).
Picking an option never saves by itself, so it's safe to look at what a mode
would leave out. The **Cancel** and **Save As** buttons stay pinned to the
bottom of the dialog.

- **Name** — the file name. A `/` or any other character your file system
  can't use in a name becomes a hyphen, so `R3 2NC (redo 9/17/26)` saves
  as one file rather than a set of folders.
- **Save** — what goes in the copy. Each choice has its number (1–6) at the
  right edge: press it to pick that choice, or Alt+number while the cursor is
  still in the Name field:
  - **As-Is** (the default) — the whole document.
  - **Send Doc** — a clean copy with comments, analytics, and undertags
    stripped, for the judge or opponent (optionally with a `SEND_`
    filename prefix).
  - **Read Doc** — the read-mode view of the document.
  - **Marked Doc** — only the cards you marked. The dialog says how many
    cards that is, beside the name.
  - **Starred Doc** — only what you starred in the outline (see
    the outline's right-click menu (above)), with the count beside
    the name. A starred card, hat or block brings the pocket, hat and
    block headings it sits under, so the copy keeps its place in the outline;
    the other blocks and hats under those headings, and their titles, are left
    out. It takes the `STARRED_` filename prefix like the other presets (see
    [Saving a starred doc](#saving-a-starred-doc)). **(Fork)** Which headings
    are starred is saved in the file itself: in a `.cmir`, and in a `.docx`
    as a hidden document property (it survives Word, and is ignored by Word and
    Verbatim), so the stars are still there when you reopen the file.
  - **Custom Save** — shows checkboxes under it so you choose exactly what
    to include: comments, analytics, undertags, **Freeze card numbers as
    text** or **Remove card numbers** (one or the other; neither keeps live
    numbering), **private notes**, and **AI comments** (the last two off
    by default).
- **Save in a previously saved location** **(desktop only)** — a
  collapsible list (it remembers whether you left it open). The first row,
  **Choose location when saving**, is the default and opens the system file
  dialog. Below it are the folders you've saved into, most recent first —
  up to five, plus any you've pinned with the ☆ (pinned folders stay at the
  top and never drop off). Select a folder and Save As writes straight
  into it, no file dialog.
- **Format** — CardMirror native (`.cmir`) or Microsoft Word (`.docx`), last
  because it's usually left alone. Switching updates the name's extension.

Send, Marked and Starred Docs **freeze their card numbers**: every numbered heading
gets its number written in as plain text, in your display format, and the
copy is no longer auto-numbered. Dropping the analytics (or the unmarked
cards) therefore does not renumber what is left, and deleting a card from
the copy during the round leaves the other numbers alone. Each of the three
can **remove** the numbers instead (Settings → Files → *Send Doc card
numbers*, *Marked Cards card numbers* and *Starred Doc card numbers*). A Read Doc keeps every heading,
so it keeps live numbering, as do As-Is and a normal save.

**Save Send Doc (Mod-Alt-S)** does the Send Doc export in one keystroke,
no dialog. Two Settings → Files options control where it goes (the
source file's folder, or a fixed folder you pick), and a third, **Send Doc
format**, which format it writes (`.docx` by default, `.cmir`, or the same
as your new documents) — the Save As dialog keeps its own format choice.
**Save Read Doc** is the same command for the Read Doc preset (the
read-mode view of the document). It has no shortcut by default — run it
from the command bar or bind a key — and has its own destination, folder,
and format settings beside the Send Doc ones.

**(Fork)** When Save Send Doc, Save Read Doc, Save Marked Cards or Save Starred Doc
finishes, a notice at the bottom says where the copy went — for example **Send doc
saved: SEND_1AC.docx in Round 3** — with a button that opens the folder with the file
selected (**Show in Finder** on macOS, **Show in File Explorer** on Windows, **Show in
folder** elsewhere). **(Fork)** A **Save As** (including the first save of a new document)
ends with a notice in the same style, **Saved to Round 3** with the file's name and the
same button. A plain **Save** (and autosave) shows no notice.

The filename prefixes for the preset saves — **Send Doc**, **Read Doc**,
**Marked Doc** and **Starred Doc** (defaults `SEND_`, `READ_`, `MARKED_`,
`STARRED_`) — are configurable under Settings → Files; change any of them, or
leave one empty for no prefix. They apply to both the Save As modes and the
silent Save Send Doc / Save Read Doc /
[Save Marked Cards](#saving-marked-cards) /
[Save Starred Doc](#saving-a-starred-doc) commands, gated on the existing
"Prefix preset saves" toggle.

### Crash recovery

**(Desktop only.)** CardMirror journals your work as you go, so if it's
killed mid-edit it offers to recover the unsaved documents the next time
you launch: each draft in the recovery list can be opened for a look,
saved, or discarded.

One safety check to know about: if a recovered draft is **older than the
file it would save over** — typically a leftover draft from a crash long
ago, surfacing after you've already edited and saved that same file in
later sessions — Save stops and asks. You can keep the newer file,
save the draft elsewhere (keeping both), or explicitly replace the file
with the older draft; the safe choice is the default. Until a recovered
draft has been saved once by hand, autosave also leaves it alone, so a
stale draft never overwrites newer work silently. Recovering normally —
your unsaved edits from the crashed session are newer than the file —
never triggers the extra question.

### Version history and Recover Previous Version

**(Desktop only.)** With **Keep version history** on (Settings →
Files), CardMirror quietly keeps periodic snapshots of your saved
documents in its own app data — snapshots are written at save time
*before* the file write happens, so even a save that hangs (a
cloud-sync folder acting up) leaves a recoverable version. Standard
keeps up to 30 days within modest disk caps; Extended keeps up to 90
days with larger caps; Custom sets the caps yourself.

**Recover Previous Version** (command bar, or the Collaboration group)
browses them. Versions list newest first, and each row tells you
what's inside: when it was saved and by what (a manual save or
autosave), its word and card counts, what changed vs the previous
version, and — most useful when something's gone missing — how many
cards that version contains that your **current document doesn't**.
Click a row to read the whole version in place: the preview renders
with your real document styling and its own navigation pane, so you
can check a version's actual content without opening anything.

When you've found the right one, **Open a copy** opens it as a new,
unsaved document — deliberately: a recovered copy can never silently
overwrite the file (or a shared session) it came from. Copy across
what you need.

For documents in a [shared session](#9-collaboration), the same
command opens the session's own change history instead — grouped by
editing bursts, with per-editor detail rows — with the same
click-to-preview and per-version digests.

### Damaged files

Structural damage to a `.cmir` file is rare, and CardMirror defends
against it in layers. Every save validates the document first: known
damage is repaired on the spot, the repaired version is what gets
written, and a notice asks you to report it (that report is how the
underlying bug gets found and fixed). On open, files carrying
known-fixable damage — like an invisible empty shell left by an old
bug — are repaired automatically and simply load.

If a file is too damaged even for the automatic repairs, the "This
CardMirror file is damaged" message offers **Repair**: CardMirror
shows you exactly what would be removed — quoting each damaged
element's text, or noting when nothing visible would be lost — and, if
you accept, opens a repaired copy. The original file is never touched:
the repaired copy opens unsaved under a "(repaired)" name, and saving
it asks where to save, so the damaged original stays intact on disk.
If you'd rather not repair, you can restore the file from a backup
instead.

### Updates

**(Desktop only.)** CardMirror checks for updates automatically — silently
at launch, then about every 15 minutes while the app is in the foreground
and whenever you switch back to it — and only speaks up when a new
version is actually ready. **(fork)** Updates come from this fork's releases, not the
upstream project's. You can turn this off with the **Check for updates
automatically** toggle in Settings → General → About this install;
**Help → Check for Updates…** always works either way.

**Going to a tournament?** The **Pause update checks for 1 week**
button (next to the auto-check toggle in Settings → General → About
this install) stops all automatic checks and downloads until the shown
resume date — nothing about the app changes mid-tournament. While
paused, the row shows when checks resume and offers a **Resume update
checks now** button. Manual checks still work.

Automatic updates never interrupt you: when a new version has been
downloaded in the background, a small **chip appears in the status bar**
("Update x.y.z ready — restart to install"). **(fork)** While the update
downloads, the chip fills in from left to right and shows the percentage
done. **(fork)** Hover the chip (or focus it with the keyboard) to see what's in
the update before you decide: a small card above it lists the headlines of that
version's release notes, with **Read the full notes…** to open them in full and
**View on GitHub** if the notes can't be loaded. Nothing installs until you
click it — on Windows, quitting the app normally also applies
a downloaded update on the way out. On macOS the update is staged the
same way and clicking the chip restarts straight into the new version;
if your install can't be updated in place (for example the app isn't in
a writable location), the chip opens the releases page instead so you
can grab the new `.dmg`.

**(fork) What's new after an update.** The first time you open a new
version, a **What's new** pop-up shows that version's release notes, the same
text as its page on GitHub. **Got it** (or Enter or Esc) closes it, **View on
GitHub** opens the release page, and links inside open in your browser. It
shows once per version. It needs a connection to fetch the notes: offline,
nothing appears and it tries again at the next launch. A fresh install doesn't
show one, and the Lite build never does.

**(fork) Plugins update the same way.** Every time CardMirror checks
itself for updates (at launch, then hourly while the app is in the
foreground, and when you check by hand), it also checks your installed
plugins. The same toggle and tournament
pause cover both. If a plugin has a newer release, the same status-bar
chip says so ("Plugin update: *name* *version*", or "*N* plugin updates
available"):
1. Click the chip and confirm to install the plugin updates.
2. The chip then reads "Plugins updated — restart to apply". Click it
   to restart. Any unsaved work is asked about first, as with any quit.

An app update takes the chip first. Plugin updates show once there's
no app update waiting.

<a id="the-notice-chip"></a>
### The notice chip

Errors and important status updates appear as a brief pop-up message,
and also land under a small **notice chip** in the status bar, where
they stay until you dismiss them. The chip shows a count and takes
the color of the most serious message waiting: grey for routine
notes, yellow when something needs your attention, red for problems.
Click it to open the list — each entry can be re-read in full,
**copied** (handy for bug reports), or **dismissed**, and **Dismiss
all** clears the lot. If the same problem fires repeatedly, it
collapses into a single entry with a ×N counter instead of nagging.

---

## 17. Settings reference

Open settings with the **gear** icon. Settings are grouped into tabs.

To find a setting without knowing its tab, type in the **Search
settings** box at the top of the dialog (it has focus when Settings
opens; **Mod-F** returns to it). Matching rows from every tab are
listed together under their tab names. A few everyday words map to
CardMirror's terms, so "toolbar" finds the ribbon settings and
"hotkey" finds Keyboard. **Esc** clears the search, and a second Esc
closes Settings.

Some rows only exist on one platform — marked *(desktop)*, *(web)*, or
*(Windows)* below — and don't appear elsewhere.

### General

Workflow and editor behavior. Bold lines below mirror the section
headers shown inside each tab.

**Workspace**

- **Three-pane workspace** — switch between one document per window and a
  single window with three panes
  (see [The multi-doc workspace](#7-the-multi-doc-workspace)).
- **Default navigation depth** — the outline level the nav pane starts
  at when a document opens (Pocket / Hat / Block / Tag; Block by
  default). The 1–4 buttons in the pane change the depth for that
  window only.
- **Navigation pane follows the cursor** — on by default. The
  outline scrolls to keep your place in sight. Moving the cursor into a
  different section brings that heading into view, and clicking the
  pane's 1–4 buttons keeps the section you were in at the top of the
  outline instead of jumping back to the top of the document. If your
  section is hidden at the current depth, the outline follows its
  nearest visible parent. The pane only moves when the heading would
  otherwise be off-screen, so typing within one section — or scrolling
  the outline by hand to look somewhere else — leaves it where you put
  it. Only the outline's scroll position moves; your cursor and the
  document stay put.
- **Navigation pane follows scrolling** — off by default. Once you
  scroll the document far enough that the cursor is out of sight, the
  outline's highlight moves to the section at the top of the window, so
  the pane shows where you are *looking* rather than where you last
  typed. While the cursor is on screen its own section keeps the
  highlight, so typing or arrowing that scrolls the page doesn't steal
  it. This only moves the highlight; whether the outline scrolls to
  show the lit row is still **Navigation pane follows the cursor**.
- **Multi-doc layout** — with three docs open, show all three at once
  (compact) or two-and-a-bit with click-to-snap (wide). No effect with
  one or two docs.

**Editor behavior**

- **Editor spellcheck** — underline misspellings in the visible document,
  including text in files you've opened (not just what you're typing).
  Right-click a flagged word for suggestions, Add to Dictionary, or
  Ignore. Off by default — debate evidence (author names, jargon) trips a
  lot of false positives.
- **Drag to rearrange** — the drag gestures that move content:
  navigation-pane row drags and the editor's pickup drag. On by
  default. Turn it off on touch devices (iPads) where scrolling with a
  finger keeps picking up headings; clicking still navigates, and pane
  resizing is unaffected.
- **Jump to doc top when read mode toggles** — when on, toggling read
  mode scrolls to the top and puts the cursor at the start.
- **Read mode: preserve paragraph integrity** — when on, read mode keeps
  each body paragraph on its own line instead of flowing a card's
  paragraphs together into one block. Body paragraphs with nothing
  read-aloud in them still disappear completely, so you never get blank
  lines. Off by default. Display-only, like the rest of read mode — the
  document isn't touched (that's what
  [Condense](#condense-pilcrows-and-case) does).
- **Redo repeats the last action** — Word's Repeat. When on, Redo with
  nothing left to redo does the last editing action again at the cursor:
  types the last thing you typed (a keyboard macro's text included,
  with autocorrect applied as you go), applies the same formatting to
  the new selection, presses Backspace, Delete, Enter, Tab or Shift-Tab
  once more, pastes the same thing again, or re-runs the last command.
  Redo still comes first whenever there is something to redo. Any key
  bound to Redo behaves this way (Mod-Y and Mod-Shift-Z by default; see
  Settings → Keyboard shortcuts). Off by default.
- **Dragging selects whole words** — a click-and-drag that leaves the
  word it started in snaps to whole words, like Word. Turn it off to
  select exactly the characters you drag over, so a selection can start
  or stop mid-word. Double-click and triple-click drags still go by word
  and by paragraph. On by default.
- **Read mode: keep entire cite** — when on, read mode shows the whole of
  any cite that has read-aloud text in it — qualifications, source, date
  and all — instead of only its cite-marked and highlighted words. A cite
  with nothing marked stays hidden. Off by default. Display-only, and
  Convert Cards to Read Mode follows it too.
- **Read mode: treat bold as a cite** — when on, read mode shows
  hand-bolded text in the cite slot as if it were cite-marked: in the
  paragraph right after a tag or undertag, if nothing is underlined or
  emphasized and some text is bold, the bold runs are read aloud (in a
  body paragraph the bold must include a number, like a date). Catches
  imported files whose cites are bold plain text instead of the Cite
  style. On by default. Display-only, and Convert Cards to Read Mode,
  read-mode copy and read-mode export follow it.
- **Read mode: show undertags** — when on, read mode shows undertags, the
  whole of each one, instead of hiding them. Off by default. Display-only,
  and Convert Cards to Read Mode follows it too. Undertag text still does
  not count toward word counts or read-time estimates unless it is
  highlighted.
- **Read mode: show background color** — when on, read mode shows text
  with a background color as well as highlighted text, so highlighting
  you locked to background (Lock Highlighting) — or an opponent's old
  highlighting — stays visible while you read your own. Off by default.
  Display-only, and Convert Cards to Read Mode follows it too.
  Background-colored text still does not count toward word counts or
  read-time estimates.

**Word counts**

- **Readers for read-time estimates** — each reader is a name and a
  words-per-minute rate, plus an optional lay-speaking rate **(fork)** in
  the **Lay speaking** section below the divider.
  The first two show live in the status bar; all appear in the Word
  Count dialog (see [Read-time estimates](#read-time-estimates)).
- **Default read-time speed** **(fork)** — **Flow** (default) or **Lay**: the
  speed a document starts on. A document you have switched keeps its own choice;
  lay needs a lay rate on a reader shown in the bar.
- **Live word count for the whole document** — on by default. Off drops
  the bar's first readout (the whole document's count and read times) so
  a narrow window can show only the specific counts you keep on. The Word
  Count button (Σ) still gives the whole-document count on demand.
- **Order of the live word counts** — the left-to-right order of the
  bar's readouts (Doc, Card, Left), with one order while editing and
  another in read mode.
- **Live word count for the current selection** — off by default. When
  on, the status bar's count and read time follow your selection as you
  change it; leave it off on very large docs if you notice drag lag.
- **Live read time for what is left to read** — off by default. When on,
  the status bar appends everything still ahead of the cursor (measured
  from the end of a selection); cheap even on large files
  (see [Read-time estimates](#read-time-estimates)).

**Find**

- **Find: remember the last search query** — when on, the find bar
  reopens pre-filled with your last search. A highlighted word or phrase
  takes priority over it.
- **Find: category priority order** — the order Ctrl-F steps through
  result groups (heading / tag / cite / other); Alt-F ignores it and goes
  purely by proximity (see [Find and Find/Replace](#find-and-findreplace)).

**Timer**

- **Timer profile** — which duration set the timer runs: High school,
  College, or Pomodoro. Each remembers its own edits.
- **Timer durations** — the active profile's speech presets (the
  preset buttons) and per-side prep total.
- **Show a fourth speech preset** — for events whose speeches come in
  four distinct lengths. The presets form a 2×2 block in order, and
  Start/Pause becomes a full-height button beside the display (a fourth
  duration field appears above). Expanded layout only — compact drops
  all presets. Off by default.

### Files

Where new documents go, how the save presets name their files, what
file search scans, and how much version history to keep.

**New documents**

- **Onboarding doc for new documents** — when on, New Document opens the
  welcome doc; off opens a single blank paragraph.
- **Default folder for new speech documents** *(desktop)* — where New
  Speech Document saves by default. Empty leaves the doc unsaved until
  you Save.
- **Default format for new speech documents** — `.docx`
  (Verbatim-compatible) or `.cmir` (native). Both autosave; `.docx`
  pauses autosave while it holds a live view or linked copy.
- **Speech document filename** — the name New Speech Document gives a
  new file: literal text plus two fields. `{speech}` is the name you
  type at the prompt (1NC, 2AC, …); `{date:...}` writes the current
  date/time with familiar tokens (`{date:YYYY-MM-DD}` → 2026-04-12;
  double a token to zero-pad it; inside the date block letters are
  tokens, so wrap a literal word in brackets: `{date:h-mmA [on] MMM D}`).
  The row previews the result as you type. Default:
  `Speech {speech} {date:M-D h-mmA}`.
- **Default file format for new documents** — the format the Save As
  dialog defaults to for a doc you haven't saved yet. Existing files
  always re-save in their own format.
- **Seed new speech docs with a Pocket heading** — when on, New Speech
  Document opens with a Pocket carrying the speech's name; off starts
  blank.
- **Default text style** — the style a new document's first line starts in:
  pick any line style from one drop-down: **Pocket**, **Hat**, **Block**,
  **Tag**, **Analytic** (the default), **Undertag** or **Clear** (a plain
  paragraph). Affects new documents only, never files you open.

**Send / Read / Marked / Starred docs**

- **Prefix preset saves** — when on, the Save As Send Doc / Read Doc /
  Marked Doc / Starred Doc presets and the silent Save Send Doc / Save Read
  Doc / Save Marked Cards / Save Starred Doc commands prepend a filename prefix.
- **Send Doc / Read Doc / Marked Doc / Starred Doc filename prefix** — the prefix
  each preset uses (defaults `SEND_` / `READ_` / `MARKED_` / `STARRED_`); change any,
  or leave one empty for no prefix.
- **Undo button after saving a Send, Read, Marked or Starred doc**
  *(desktop, fork)* — off by default. When on, the notice after Save Send Doc /
  Read Doc / Marked Cards / Starred Doc saves to its location names the folder
  it went to and has an **Undo** button that moves the new file to the trash (it
  replaces **Show in folder**). It never changes where a save goes: a kind of
  save with no location set (a document you haven't saved yet in same-folder
  mode, or a fixed-folder choice with no folder) still opens the Save As dialog
  to ask. These saves never replace a file: if the name is already taken, the
  new file is saved as **name (1)**, **name (2)** and so on, so Undo is always
  offered.
- **Send Doc destination** *(desktop)* — whether Save Send Doc writes
  beside the source file or into a fixed folder
  (see [Saving a send doc](#saving-a-send-doc)).
- **Send Doc folder** *(desktop)* — the fixed folder used when the
  destination above is "Fixed folder."
- **Send Doc format** — the format Save Send Doc writes: `.docx`
  (default), `.cmir`, or the same as new documents. The Save As dialog is
  unaffected.
- **Send Doc card numbers** — freeze the card numbers as heading text
  (default) or remove them. Read by Save Send Doc and by the Save As
  dialog's Send Doc preset; Custom save has its own choice.
- **Read Doc destination / folder / format** *(destination and folder:
  desktop)* — the same three options for the Save Read Doc command (unbound
  by default; run it from the command bar or give it a key).
- **Marked Cards destination** *(desktop)* — whether Save Marked Cards writes
  beside the source file or into a fixed folder (see
  [Saving marked cards](#saving-marked-cards)).
- **Marked Cards folder** *(desktop)* — the fixed folder used when the Marked
  Cards destination is "Fixed folder."
- **Marked Cards format** — the format Save Marked Cards writes: `.docx`
  (default), `.cmir`, or the same as new documents. The Save As dialog is
  unaffected.
- **Marked Cards card numbers** — freeze the card numbers as heading text
  (default) or remove them. Read by Save Marked Cards and by the Save As
  dialog's Marked Doc preset; Custom save has its own choice.
- **Starred Doc destination / folder / format / card numbers** *(destination and
  folder: desktop)* — the same four options for the Save Starred Doc command
  (unbound by default; see [Saving a starred doc](#saving-a-starred-doc)). The
  card numbers choice is also read by the Save As dialog's Starred Doc preset.

**File search**

- **File search folders** *(desktop)* — the roots scanned for the palette's
  file search (the `f` prefix). Adding a folder scans it right away; removing
  one drops it from the index. Each folder row has a **Browse…** button, so
  a folder that gets renamed or moved can be repointed in place instead of
  removed and re-added. Empty disables file search (see
  [The Search Everything palette](#the-search-everything-palette-mod-shift-space)).
- **File search: file formats to list** *(desktop)* — which document
  formats appear in results: both `.cmir` and `.docx`, or just one.
- **File search: objects to find within a file** *(desktop)* — which
  structural objects (blocks, tags, cites, …) the palette lists when you
  dive into a file.
- **File search: default outline depth** *(desktop)* — how far a file's
  outline is expanded the moment you dive in.
- **File search: tie-break order** *(desktop)* — how equally-relevant file
  results (and the browse list before you type) are ordered: **Recency**
  (most-recently-edited first, the default) or **Alphabetical**.
- **File search: auto-pin recent & frequent files** *(desktop)* — keeps
  recent and frequent files warm for instant dives; turn off to warm only
  files you pin by hand.

**Version history**

- **Keep version history** *(desktop)* — periodic snapshots of saved
  documents, kept on this computer and browsable with
  [Recover Previous Version](#version-history-and-recover-previous-version).
  **Standard** (the default) keeps up to 30 days within modest disk
  caps; **Extended** keeps up to 90 days with much larger caps and can
  use several gigabytes; **Custom** sets the per-document and total
  disk caps yourself (0 = uncapped). Off stops new snapshots; a
  Clear button removes existing ones. Never a substitute for saving —
  the crash journal guards unsaved work; this is a browsable trail
  behind your saves.

### Appearance

How things look. None of these change the file — only your view (see
[Appearance and accessibility](#18-appearance-and-accessibility)).

**Theme & chrome**

- **Theme** — light, dark, or follow the system. Controls the chrome
  (ribbon, nav, status bar).
- **Document background** — the document area's own light/dark surface,
  independent of the chrome theme above. **Light** (default): the
  document stays paper-like even with a dark chrome. **Dark**: the
  document is dark even with a light chrome. **Follow app theme**: the
  document tracks whichever theme the chrome is currently showing.
- **Icon style** — modern line icons (default) or classic glyphs;
  interface only.
- **Show extra formatting buttons** — the general word-processor buttons:
  Undo and Redo, bold, italic, underline, strikethrough, superscript,
  subscript, Table, Insert image and the card-numbering buttons. On by
  default; turn it off to hide them. Their commands and shortcuts work either
  way.
- **Ribbon tooltips** — what a hovered ribbon button shows: both, label
  only, shortcut only, or none.

**Custom ribbon buttons**

- **Custom ribbon buttons** — up to 10 buttons of your own to the right
  of the comments buttons, each running a command of your choice with an
  icon picked from a 54-icon set. Bindable commands are any ribbon
  command, the generated Toggle/Cycle setting commands, and any enabled
  plugin's commands. Rows reorder with up/down arrows, and row order is
  ribbon order (the section fills two per column). With none configured
  the section is hidden; it's the third thing to disappear when the
  ribbon runs out of room.

**Document typography**

- **Style font sizes (pt)** — render size for each named style.
- **Style typography** — bold / italic / underline / box per named
  style, including: hat underline style (double, the classic look, or
  single), whether pockets draw their box (and its thickness), the
  emphasis box thickness, the underline thickness (blank = the font's
  automatic weight; applies to underline, emphasis, and underlined
  cites), and whether substructure letters are bolded.
  The font-size editor above it has a reset button that restores every
  style's default size.
- **Underlines follow font color** — off by default: an underline stays
  the body text color whatever color the words are, including the
  underline of hats and blocks. On draws it in the text's color, the way
  Word does. Display-only; the file and exports are unchanged.
  To give underlines their own color in particular places (say, yellow
  lines under blue analytic text), pick one under Accessibility → Color
  overrides → Document text: **Analytic underline** (underlined text in
  analytics), **Tag underline** (underlined text in tags), or **Cite
  underline** (text carrying the cite style — not the rest of a cite
  line). Each recolors only the line, never the words, leaves underlines
  elsewhere alone, and is display-only too. Over highlighted or shaded
  text the line stays black or white so it remains readable.
- **Body font** — the editor's content font, including dyslexia-friendly
  options.
  Not limited to the list: choose **Other font...** at the bottom to type
  the name of any font installed on your computer (suggestions appear as
  you type where the system can list them, and the × in the box clears
  it to show the whole list). If the name is not found, a note says a
  fallback font will be shown. A font chosen this way shows as **Other
  font...** with its name in the box whenever you come back to Settings.
  Display-only, like the rest.
- **Line spacing** — the line-height multiplier, per paragraph type.
- **Paragraph spacing** — blank space before and after each paragraph
  type, in points (distinct from line spacing, which is the gap between
  lines).
- **Style colors** — the color of Analytic and Undertag text (the same
  control as Accessibility → Color overrides → Document text).
- **Distinguish background color from highlighting** — overlays a
  deliberately faint dot grid on background color so it can be told
  apart from highlighting at a glance. On by default — the two stay
  visually identical. Display-only; the file and anything you copy or
  export are untouched.
- **Show character styles** — show the cite / underline / emphasis
  buttons in the ribbon.

**Formatting panel**

- **Formatting panel** — how the Pocket / Hat / Block / Tag / Analytic
  buttons read: labels, shortcuts, both, or hidden.
- **Preview styles in formatting panel** — make the formatting buttons
  preview the look of the style they apply.

**Nav pane & indicators**

- **Format nav pane entries by type** — style navigation entries by
  heading level and type (on), or as a uniform list where only
  indentation shows hierarchy (off).
- **Nav pane text size (%)** — make the text of navigation-pane entries
  larger or smaller, from 50 to 200 percent of the default size.
- **Cite preview on hover** — show a card's cite-formatted text beside its
  navigation-pane entry when you hover.
- **Flashcards-due dot** — show a red dot on the ribbon's Manage
  Flashcards button when cards are due for review today. On by default.

**Timer display**

- **Prep button label style** — how the Aff / Neg prep buttons are
  marked: text (A: / N:), color, or both.
- **Compact timer layout** — drop the 9 / 6 / 3 presets and collapse the
  two prep clocks into one (with a ⇄ side-switch), keeping Reset and
  Pop-out stacked on the left.
- **Flash timer when countdown is low** — flash the timer display red as
  remaining time crosses each alert point.
- **Alert points (seconds remaining)** — the comma-separated
  seconds-remaining values (default 5, 3, 1) at which the flash and the
  audible alert fire.
- **Audible timer alerts** — play a short beep at each alert point and a
  double beep when time runs out; exactly one sound plays regardless of
  how many windows are open. Off by default.
- **Alert volume** — loudness of the timer beeps, 0–100.

**Card numbering** *(see §2 — all display-only)*

- **Show card numbering** — whether the automatic card numbers appear at all.
- **Number format** and **substructure format** — how the number and its
  sub-part are written, set independently.
- **Separator** — what goes between a number and its substructure (period,
  hyphen, m-dash, n-dash, colon, or a double / triple hyphen).
- **Capitalize substructure** — upper- or lower-case the sub-part.
- **Number color** — the color of the numbers, linked to the Accessibility
  color overrides. Or check **Match heading** to have each number follow its
  own tag or analytic's text color instead — including a manual font color,
  when it covers the heading's entire text.
- **Number indent** and **substructure indent** — how far each is indented.

### Editing

Typing helpers and the behavior of the cutting and condense commands
(see [Cutting and formatting cards](#3-cutting-and-formatting-cards)).

**Typing**

- **Smart quotes** — curl a straight `'` / `"` to the right direction as you
  type; Backspace right after reverts. Off by default.
- **Link URLs as you type** — link a web address the moment a space or Enter
  follows it. Off by default; the Link URLs command covers existing text.
- **Custom dash** — turn a typed `---` (or `--`, your choice) into an en
  or em dash (spaced or unspaced) on the trigger's last hyphen;
  Backspace right after reverts to the literal hyphens. Off by default.
  **(fork)** Optionally convert the other trigger too, with its own style.
- **Auto-capitalize tags and analytics** — sentence starts (and a
  standalone `i`) capitalize as you finish each word, in tags and
  analytics only; Backspace right after reverts. Off by default.
- **Custom autocorrect** — your own replace-as-you-type entries, with
  duplicate-entry refusal and clash warnings against the other typing
  aids; Backspace right after reverts to what you typed. Off by default.

**Custom styles**

- **Custom styles** — your own named character styles. Each is a dropdown:
  pick bold, italic, strikethrough, super/subscript, a text colour, a
  highlight, a font and a size, and watch the live sample. **Edit as JSON**
  shows the whole list as raw JSON (a list of `{ "name", "format" }`, with
  format keys `bold`, `italic`, `strikethrough`, `superscript`, `subscript`,
  `color`, `highlight`, `font`, `size`) so you can paste styles between
  machines. Every style is a **Style: …** command: run it from the command bar,
  bind a key in Keyboard shortcuts, or add it as a custom ribbon button.
  Running it on text that already has all of it removes it again. Up to 24.

**New paragraph on Enter**

- **Enter at the end of a structural style creates** — six dropdowns,
  one per structural style, choosing what pressing Enter at the *end*
  of that style creates. "Normal paragraph" (the default for all six)
  keeps today's behavior. Any other choice acts exactly like pressing
  Enter and then that style's key on the new line — including card
  splits — so Tag → Tag starts a fresh card on every Enter, and
  Analytic → Analytic chains analytics. One Ctrl-Z undoes the whole
  step.
- **Every new line is an analytic** *(Fork)* — off by default. When on,
  pressing Enter at the end of a plain paragraph, an analytic, a heading or a
  tag starts the next line as an analytic, for taking notes straight into a
  doc. Card text (the body, cite and undertag lines inside a card) is left
  alone, so Enter there still adds a line to the card. Enter in the middle of a
  line still just splits it, and a style chosen in the dropdowns above for that
  kind of line wins.

**Condense**

- **F3 condense: preserve paragraph integrity** — keep paragraphs
  separate (on) or merge collapsible runs (off).
- **F3 condense: use pilcrow markers** — when merging, mark each old
  paragraph break with a 6-pt ¶ so Uncondense can restore it.
- **Condense after Paste Text (F2)** — run your default condense
  automatically on pasted text.
- **Condense: heading handling** — how selection condense treats
  headings, cites, and undertags: Strict (block it), Respect (keep them
  separate, default), or Demolish (merge everything).
- **Condense with warning: marker delimiter** — the bracket style around
  the PARAGRAPH INTEGRITY PAUSES / RESUMES markers.

**Paste**

- **Smart paste conversion** — recognize content copied from Microsoft
  Word or haku.cards and convert it into CardMirror structure on paste
  (see the Smart paste section above). On by default; Paste Text (F2)
  always pastes plain.

**Cites**

- **Copy Previous Cite: nearest cite only** — Copy Previous Cite
  (Alt-F8) copies only the single nearest preceding cite paragraph (the
  default). Off copies every cite under the most recent source, the
  Verbatim-style behavior.

**Formatting operations**

- **Extract Undertag: wrap in quotes** — wrap the excerpt that Extract
  Undertag pulls in double quotes.
- **Bridge formatting across gaps automatically** — when you format a word
  next to an already-formatted one, close the small gap so the styling reads as
  continuous (the manual Fix Formatting Gaps command is unaffected). Body text
  only.
- **Bridge formatting across** — which gaps the automatic bridging closes:
  whitespace and punctuation (default), or whitespace only.
- **Shrink to size (points)**, **Shrink to size: warning before the text**,
  **Shrink to size: warning after the text** *(Fork)* — the size, and the two
  warning lines, used by Card ▸ Shrink to N pt (above). Defaults: 4 pt,
  `<<TEXT CONDENSED, NONE OMITTED>>` and `<<PARAGRAPH BREAKS RESUME>>`; an
  empty line setting leaves that line out.
- **Shrink keeps protected text at Normal size** — keep Omitted spans,
  warning markers, and your custom protections full-size when Shrinking.
- **Custom shrink protections** — extra strings (or regexes) Shrink
  should leave at Normal size.
- **F9 toggle-off also clears direct formatting** — toggling underline
  off also strips direct formatting in the range.

**Create Reference**

- **Include the FOR REFERENCE heading** — start the copied excerpt with
  the `<<CITE FOR REFERENCE>>` heading line (on by default). The three
  settings below shape that line and are disabled while it's off.
- **Heading delimiter** — which bracket pair wraps the heading:
  `<< >>` (default), `[ ]`, `[[ ]]`, `< >`, `{ }`, or `{{ }}`.
- **Include the cite in the heading** — whether the card's cite appears
  (the SMITH 24 in `<<SMITH 24 FOR REFERENCE>>`).
- **Custom heading text** — replace the FOR REFERENCE label with your
  own. Type `%Cite%` where the cite should go — e.g. `FROM %Cite%`
  gives `<<FROM SMITH 24>>`; without `%Cite%` the cite is
  prepended as usual. Leave empty for the default label.
- **Reduce text size** / **Reduce text size by (points)** — whether the
  excerpt's text shrinks, and by how many points (default 3; never below
  1pt).
- **Highlights become** — what happens to highlighted text in the
  excerpt: a grey background (default), a background in the same color
  as the highlight (like the Highlight to Background command), kept as
  highlights, or removed.
- **Use Gray-50% body text** — render the excerpt's body text in gray;
  the heading line stays black.

**Highlighting**

- **Highlight underlined text only** — when on, highlight and background
  color paints (F11, Mod-F11, the paintbrush, and the color pickers) only
  land on body text that is underlined or emphasized; in a word that
  mixes emphasis and plain underline, only the emphasized part is
  painted (a word is what a double-click selects, so a dash or comma
  splits words; a dash joining two painted words is painted with them,
  and punctuation beside a space is left to the gap bridging). Tags,
  cites, analytics and the pocket / hat / block headings
  always paint whole. Toggling off and the "no color" pen still clear
  the whole selection, and when nothing in the selection is underlined
  the key removes whatever highlight is there, so removal is never
  blocked by the filter. Composes with the automatic gap bridging. Off by
  default.

**Standardize exceptions**

- **Highlighting exception** — the highlight color that "Standardize
  Highlighting (with Exception)" leaves untouched. One of Word's 15
  highlight colors; defaults to yellow.
- **Background color exception** — the background color that "Standardize
  Background Color (with Exception)" leaves untouched. Any color; defaults
  to yellow.

**Default colors**

- **Default highlight color** — the highlight that **Reset to Default
  Colors** (command bar; unbound) puts back on the highlight swatch picker.
  One of Word's 15 highlight colors; yellow by default.
- **Default background color** — the background color the same command
  puts back on the background-color swatch picker. Any color; the picker's
  own starting light gray by default.

**Acronym marking**

- **Custom acronym letters** — teach the acronym commands (Alt-F10
  emphasize, Alt-F11 highlight, Underline Acronym) which letters to mark
  for specific phrases instead of each word's first letter. Type a
  phrase, then click its letters in the picker — the marked letters are
  exactly what the commands will mark when your selection is that phrase.

**Insert surfaces**

- **Show dropzone shelf** — show or hide the dropzone pill; the shelf
  still works when hidden
  (see [Send-to-speech and the dropzone](#send-to-speech-and-the-dropzone)).
- **Show quick card buttons** — show the Quick Cards ribbon cluster (off by
  default; quick cards still work while hidden, and the command bar still opens
  by shortcut).
- **Insert at cursor: headings go after the current section** — cards and
  headings inserted at the cursor (Receive pill, dropzone shelf, send to
  speech, quick cards) land at the first valid slot at or after the cursor:
  a card after the card you're in, an F5 hat after the end of the F5 section
  you're in. Off (the default) snaps to the nearest slot in either
  direction, which can put an F5 above the F5 heading you're under when the
  cursor is near its top. Text and card contents are unaffected.

**Translation**

- **Translation** — backend (MyMemory / Anthropic / Google Cloud
  Translation), source and target languages, MyMemory email, and Google
  API key for the Translate command (Mod-Shift-T). See
  [Translate](#13-ai-features).
- **Prepend a "translation by" marker** — put a `[TRANSLATION BY …]` line
  above the translated text on the clipboard. On by default.

**Cards from Logos (fork)**

These apply to cards you insert from Logos (`g` in
[Search Everything](#the-search-everything-palette-mod-shift-space)). They
aren't available in CardMirror Lite.

- **Condense cards from Logos** — run one of the four Condense commands on
  the card as soon as it's inserted. Off by default.
- **Shrink cards from Logos** — run Shrink Card Text or Smart Shrink on the
  card, after any condense. Off by default.
- **Highlight color for cards from Logos** — the color Logos highlighting is
  applied in, since Logos only records which words were highlighted. **Use
  default** follows your default highlight color.

Each one runs exactly like the command you'd run yourself, with your usual
condense and shrink settings, and is its own undo step. The cursor ends up
on the line below the card.

### Keyboard shortcuts

Rebind any command on the **Keyboard shortcuts** screen (Settings → Keyboard
opens it): search for it, click **+** to add a binding, **×** to remove one,
**↺** to restore its default. A few window-level shortcuts
(like Mod-W) are handled by the OS and can't be overridden (see
[Keyboard shortcuts](#19-keyboard-shortcuts)).

**(fork)** On macOS, binding a key that macOS itself uses (Quit, Hide,
Hide Others, Log Out, the screenshot keys) shows a warning. It doesn't stop
you, since you can remap some of those in System Settings. Shortcuts that
use the Control key show as **⌃** and Command shortcuts as **⌘**.

### Comments & AI

- **Comment author name** — the name attached to comments you write.
- **Comment author initials** — the badge on your comments;
  auto-derived from the name if left blank.
- **Enable AI features** — master switch for the AI comment features;
  needs an API key (see [AI features](#13-ai-features)).
- **AI provider** — Anthropic, OpenRouter, or Google Gemini **(fork)**.
- **Anthropic API key** — stored locally; sent only to api.anthropic.com.
- **Gemini API key** / **Gemini model (advanced)** **(fork)** — shown when
  the provider is Google Gemini; the key is sent only to Google's
  Generative Language API.
- **AI model (advanced)** — the Claude model id all AI features use; blank
  uses the model built into your release. Set a newer id if the built-in
  one is retired. A malformed entry is ignored.
- **Enable Clod mode** — the playful in-flight placeholder ("Clod is
  making toast…") while the AI composes a reply.
- **AI cite-creator prompt** — the system prompt the cite creator uses.
  Pick the built-in default or one of up to ten named presets you've
  saved; **Edit** changes the selected preset, **New preset** saves a
  copy of the prompt in use under a new name, **Delete** (click twice)
  removes it. Each preset has a bindable *AI Cite Creator: Use Prompt
  Preset N* command, and *Use Built-in Prompt* switches back.

### Accessibility

- **Reduce motion** — turn off UI animations: follow the system, always
  on, or always off.
- **Steady text cursor (no blinking)** — stop the text cursor blinking and
  show a steady caret instead. Off by default.
- **Remove bold from cites** — render cite-marked text at normal weight
  instead of bold, for readers who find dense bold runs visually
  crowding. Display-only: exports and other machines still see the
  standard bold cite. Off by default.
- **Default document zoom** — the body-text zoom level documents open at, and
  reset to on reload (zoom is per-editor and does not persist across reloads).
  50–300%, 100% by default.
- **Text alignment** — center or fully justify text per structural
  style (tags, paragraphs, card bodies, analytic bodies, analytics,
  undertags, cite paragraphs). Pockets, hats, and blocks keep their
  normal look, and a paragraph you've aligned yourself keeps its own
  alignment.
- **Maximum text width** — cap how wide the document text column gets,
  so reading doesn't require sweeping your eyes across the whole
  screen. Off by default; when on, choose whether the column sits
  centered or pinned to the left or right edge. In
  [reading view](#reading-view) it caps the column width instead.
- **Reduce animations in reading view** — make
  [reading view's](#reading-view) page flips instant instead of
  animated. Off by default; the global reduce-motion preference also
  flattens them.
- **Screen reader support** *(desktop)* — let screen readers and other
  assistive technology read CardMirror. **Off by default**: a current Chromium
  bug crashes the window (white screen, lost work) while building the
  accessibility tree, so CardMirror disables it to stay stable. Turn it on only
  if you rely on a screen reader — it re-activates the known crash — and restart
  CardMirror to apply.
- **Color-vision friendly palette** — remaps the colors that carry meaning
  (annotation accents, voice-mode dots, prep-timer Aff/Neg, search-match
  highlights, category chips) onto a palette engineered to stay
  distinguishable under red-green and blue-yellow color-vision deficiencies.
  Works with both light and dark themes; any colors you set under **Color
  overrides** still win. This preset changes CardMirror's interface colors
  only — highlights and background colors stored in documents are
  untouched. For those, use the **Override highlight/background color**
  settings below and the status-bar color names setting above.
- **Distinguish annotations by underline shape** — add a shape-coded
  underline to in-document annotation ranges so you can tell them apart
  without relying on their tint colors: comments dotted, flashcards
  solid, AI threads dashed, private notes double. Off shows just the
  tinted backgrounds. Works independently of the palette above.
- **Italicize analytic entries in the nav pane** — show the navigation
  pane's Analytic entries in italics so they stand out from tags by
  shape, not color alone. Also useful in dark mode and with "Format nav
  pane entries by type" off, where the analytic color cue doesn't
  appear at all.
- **Override highlight color in display** — render highlights in your
  chosen colors regardless of what's stored on the mark (display-only).
- **Highlight override colors** — up to three ordered colors; the
  most-common highlight in the doc maps to the first, the next to the
  second, the rest to the last.
- **Override background color in display** — the same, for background
  color.
- **Background override colors** — the colors used for the above.
- **Show highlight & background color names in the status bar** — the
  status bar
  reports the actual stored color names for the text at your cursor
  (e.g. `Hl: Yellow · Sh: none`). Highlight hues often carry meaning in
  shared files; this gives you that meaning as text — useful if colors
  are hard to tell apart, or alongside the overrides above. Works in the
  three-pane workspace too (it follows the focused pane).
- **Color overrides** — override any interface color (and document text);
  your picks win over the built-in themes and presets.
- **Interface font** — the font for the app's interface (ribbon, dialogs,
  navigation, comments), separate from the body font; includes
  dyslexia-friendly options.
  **Other font...** at the bottom of the list takes any installed font
  name here too.

**Plugins** — the Plugins tab has its own chapter: see
[section 20](#20-plugins-experimental).

---

## 18. Appearance and accessibility

Everything visual in CardMirror is customizable, and — importantly — your
display choices **never change the file**. The way you like to see Tags is
separate from how Tags look for everyone else (to change that for
everyone, apply direct formatting in the document itself).

- **Themes.** Light, dark, or follow the system. *Cycle Theme* rotates
  through them.
- **Icon sets.** Modern line icons (default) or classic emoji/text
  glyphs.
- **Per-style colors.** Set the color of Analytics, Undertags, and other
  styles for your own viewing.
- **Accessibility overrides.** Remap highlight and background colors,
  override document text color, and pick dyslexia-friendly body fonts
  (Atkinson Hyperlegible, Lexend, OpenDyslexic, and others). CardMirror
  also forces readable contrast on highlighted and shaded text
  automatically. A **Steady text cursor (no blinking)** option (off by
  default) replaces the blinking caret with a steady one.
- **Zoom.** **Mod-=** / **Mod--** zoom the document text; the status bar
  shows the level between − and + buttons. **(Fork)** There's no reset
  button any more; the **Reset Zoom** command (command bar, or a shortcut
  you give it) still returns to 100%. Zoom is **per editor** — it applies only
  to the document you're in, so you can zoom one document in while another
  stays out, independently per pane in the three-pane workspace. It doesn't
  sync across windows or persist; instead documents open at a default you can
  set (Settings → Accessibility → **Default document zoom**, 100% by default)
  and reset to it on reload. You can also pinch on a trackpad or hold Ctrl and
  scroll. **(Desktop only:)** **Mod-Alt-=** /
  **Mod-Alt--** scale the whole interface uniformly across windows, not just
  the document.

---

## 19. Keyboard shortcuts

All defaults; rebind any of them in **Settings → Keyboard shortcuts**.
**Mod** = Ctrl (Windows/Linux) or ⌘ (macOS).

**(Fork) The keyboard map.** The **Keyboard shortcuts** screen (the keyboard
button in the top-right ribbon, or the **Keyboard** tab in Settings, which
opens the same screen) opens on a picture of your keyboard. Each key
shows the command it runs. The row of modifier buttons (⌘ command, ⌃ control,
⌥ option, ⇧ shift on a Mac; ctrl, alt, shift elsewhere) switches the layer, so
turning on **command** shows everything on ⌘+key. Click the buttons, or just
hold the real keys. It detects your system on its own.

- Click a key to see its command, and the same key with other modifiers below.
- A small dot on a key means it is also used on another layer. A red **!**
  means two commands share it (only one runs).
- **Use this key for** is on every key. It shows what the key does now and
  lets you pick a different command from the list, one key at a time (a key
  already used by another command is taken from it, like in Settings). Choose
  **Nothing (unassigned)** to clear a key.
- It always shows your current bindings: defaults, your changes, plugin
  commands and keyboard macros. Rebind something and the map changes with it.
- Below the map is the list of every command with its keys. Search it, click
  **+** on a row to add a binding, **×** on a key to remove it, or **↺** to
  restore that command's defaults. **Restore all defaults** and the **Keyboard
  macros** are at the very bottom.

### Keyboard macros

A keyboard macro types something when you press its key. In **Settings →
Keyboard → Keyboard macros**, press **+ Add macro**, type the text, and set its key
with **+** on the row. A macro key beats any command on the same key.

**(Fork)** A macro can type **formatted** text. Press **Format…** on its row and a small
editor opens:

1. Type what the macro should type, on one line or several.
2. Style it with the buttons, or the same shortcuts you use in a document (F7
   Tag, F8 Cite, F9 Underline, F10 Emphasis, F11 Highlight). The **Style** buttons
   are Pocket, Hat, Block, Tag, Analytic and Undertag. The **Emphasis and marks**
   buttons are Cite, Underline, Emphasis, Highlight, Bold, Italic and Clear.
3. **Save macro** (or **Ctrl/⌘+Enter**). **Esc** or **Cancel** throws the changes away.

Pressing the macro's key then types the text with all of that formatting. A single
plain line is typed into the line you are on, so a macro of a few underlined and
emphasized words works mid-sentence. With a Tag, a Cite or several lines it is
inserted the way a paste of the same text would be, which makes a macro a whole card
shell: a tag, a cite line and a body with its underlining. The macro's row shows a
preview with the styling, and **Edit formatting** reopens the editor. Word-style
Repeat repeats a formatted macro as a paste. A macro whose formatting can't be read
types its plain text instead.

### Structure and formatting
| Shortcut | Action |
|----------|--------|
| F4 / F5 / F6 / F7 | Pocket / Hat / Block / Tag |
| Mod-F7 / Mod-F8 | Analytic / Undertag |
| F8 | Cite |
| F9 / Mod-U | Underline |
| F10 / Alt-F10 | Emphasis / Emphasize acronym |
| Mod-F10 | Remove Emphasis |
| F11 / Alt-F11 | Highlight / Highlight acronym |
| Mod-F11 | Highlight with white |
| Mod-Shift-F11 | Background color |
| Mod-Z / Mod-Y | Undo / Redo (Mod-Shift-Z also redoes) |
| Mod-B / Mod-I | Bold / Italic |
| Mod-K | Add / remove hyperlink (fork) |
| Mod-Shift-= | Superscript (Subscript is unbound by default; Mod-= is Zoom In) |
| F12 | Clear formatting |
| F2 | Paste Text |
| F3 / Alt-F3 / Mod-Alt-F3 | Condense / no integrity / with pilcrows |
| Mod-Alt-Shift-F3 | Uncondense |
| Shift-F3 | Toggle case |
| Mod-8 | Shrink |
| Mod-Alt-8 | Smart Shrink |
| Alt-F8 | Copy previous cite |
| Tab / Shift-Tab | Indent / Outdent |
| Mod-Alt-Up / Mod-Alt-Down | Move container (card / section) up / down |

### Moving and selecting
On macOS, use **Alt/Option** in place of **Ctrl**. Add **Shift** to any of
these to extend the selection.
| Shortcut | Action |
|----------|--------|
| Ctrl-Left / Ctrl-Right | Previous / next word |
| Ctrl-Up / Ctrl-Down | Previous / next paragraph |
| PageUp / PageDown | Previous / next heading |
| Alt-A | Select the current heading and everything under it |

### Find, files, and Quick Cards
| Shortcut | Action |
|----------|--------|
| Mod-F / Mod-H | Find / Find and Replace |
| Alt-F | Find without grouping |
| Mod-Shift-Space | Search Everything palette (files `f`, folders `/`, cards `e`) |

### Speech, comments, and AI
| Shortcut | Action |
|----------|--------|
| `` ` `` / Alt-`` ` `` | Send to speech at cursor / at end |
| Mod-`` ` `` | Send to dropzone |
| *(unbound)* | Send to the starred recipient / group — bind it in Settings |
| Mod-P / Mod-Alt-Shift-P | Insert most recently received card at cursor / at end of doc |
| Mod-Shift-N | Add note to selection |
| Mod-Shift-Q | Ask AI about selection |
| Mod-Shift-X | Format cite from selection (AI) |
| Mod-Shift-R | Repair OCR/PDF text in selection (AI) |
| Mod-Alt-R | Repair Formatting in selection (AI) |
| Mod-Shift-T | Translate selection to clipboard (AI) |
| Mod-Shift-D | Toggle a reading-position marker (Space / Enter also work in read mode) |

### Files and view
| Shortcut | Action |
|----------|--------|
| Mod-S / Mod-Shift-S | Save / Save As |
| Mod-Alt-S | Save Send Doc |
| Mod-Alt-M | Save Marked Cards |
| Mod-Alt-P | Print… |
| Mod-= / Mod-- | Zoom in / out |
| Mod-Alt-= / Mod-Alt-- / Mod-Alt-0 | Interface scale up / down / reset (desktop) |

### Multi-doc workspace
| Shortcut | Action |
|----------|--------|
| Mod-1 / Mod-2 / Mod-3 | Focus slot 1 / 2 / 3 |
| Mod-Shift-1/2/3 | Move active doc to slot |
| Mod-Shift-F | Expand / restore the focused slot |
| Mod-W | Close the focused document or window |

### Voice control (desktop)
| Shortcut | Action |
|----------|--------|
| Alt-Shift-V | Start / stop a voice control session |

The full, current list is always in the app: press **📖** in the ribbon.

---

## 20. Plugins (experimental)

Plugins extend CardMirror with new commands and integrations written
by third parties. The system is experimental and desktop-only.

**Turning it on.** The Settings → **Plugins** tab holds the master
switch (**Enable plugins** — takes effect on the next launch) and the
install list.

**Installing.** Paste a GitHub URL or `owner/repo` into the install
field. Plugins run with **full access to CardMirror and your
documents**, so installs are limited to a curated list, and every
install shows a consent prompt naming the exact GitHub repository the
code comes from — nothing is written until you accept. The first
listed integration is the companion plugin for the
[ebb](https://github.com/shreerammodi/ebb) flowing app. (If you run a
self-hosted relay, its operator curates the list; see the relay
README.)

**Using.** A plugin's commands appear in the command palette and the
printed shortcut reference, can be rebound in Settings → Keyboard like
any built-in command, and can be bound to
[custom ribbon buttons](#17-settings-reference).

**Plugin settings.** A plugin that offers its own options shows a
gear on its row while it's enabled. Clicking it opens a small dialog
of the plugin's settings; changes apply immediately, and Done just
closes. Some plugins include collapsible help sections there too, such
as how to set them up; click a section's title to expand it. A plugin
loaded with **Load plugin from file…** also gets a row, marked "loaded
from file (this session)", so its settings are reachable **(fork)**.

**Updating.** *(Fork)* Plugins are checked for updates along with the
app, and updates show on the status-bar update chip (see
[Updates](#updates)). Each row's **Check for updates** button checks
that one plugin right away.

**Uninstalling.** The Uninstall button removes the plugin, its
settings, its shortcuts, and any custom ribbon buttons bound to its
commands immediately; any background code it was running stops on the
next launch. Note that a companion *app* (like ebb itself) connects
to CardMirror separately from its plugin — uninstalling the plugin
doesn't cut that connection. That's what **External apps** below is
for.

**External apps.** Companion apps on your computer can insert text
into your documents, jump you to sources, and update the text of a
card they previously took from you - all over a local connection. The
External apps section of this tab controls who may: the first time an
app sends, CardMirror asks — **Always Allow / Allow Once / Deny** —
naming the app, and remembers your answer in a list here where you
can flip a decision or forget an app (it will ask again next time).
The policy dropdown above the list sets the overall stance: **Ask for
each app** (default), **Allow all** — every sender accepted,
including older apps that don't identify themselves — or **Block
all**. Under the default policy, an app too old to identify itself is
turned away and CardMirror tells you to update it. An update to a
card arrives quietly - it changes the text in place without raising a
window or moving your cursor - and Undo reverses it like any edit of
your own. Only the words that changed are replaced, so highlighting,
links and comments on the rest of the line stay put. It can only reach
a pocket, hat, block, tag, analytic, undertag or cite: the
body of a card is never rewritten from outside, the same way its
quoted text is never what a companion app is given in the first
place. Like Verbatim Flow, this section works regardless of the
Enable plugins switch.

**Connecting Ebb.** [Ebb](https://github.com/shreerammodi/ebb) is a
flowing app with a two-way CardMirror integration: send what you're
reading onto your flow, and jump from a flow cell back to the passage
it came from. To set it up:

1. Install and open Ebb itself at least once (its own releases page
   has installers; CardMirror and Ebb must run on the same computer).
2. In CardMirror, turn on **Enable plugins** in Settings → **Plugins**
   (takes effect on the next launch), then paste
   `shreerammodi/cardmirror-ebb-plugin` into the install field and
   accept the consent prompt.
3. The first time Ebb selects something in CardMirror (see below),
   the standard External apps prompt asks whether to allow it —
   choose **Always Allow** to set it up once.

The plugin adds its commands to the command palette (rebindable like
any command, and bindable to custom ribbon buttons): **Send to Flow**
pushes the current card or selection into the active Ebb sheet, with
variants for one-cell-per-line or everything-in-one-cell; **Reveal in
Flow** selects the Ebb cell that came from the current passage,
cycling through matches; **Choose Flow App** picks the target when
more than one flow app is available. The plugin's gear icon holds its
two settings — the default send layout, and how many empty cells to
leave after each send.

Everything travels over a local connection between the two apps on
your computer; nothing about your flows or documents goes online.
Requires an Ebb build newer than 0.6.1.

**Verbatim Flow.** On Windows, the **"Keep a Verbatim Flow connection
warm"** toggle sits at the bottom of this tab. It's a bundled
integration rather than an installable plugin, so it works regardless
of the Enable plugins switch
(see [Send to Verbatim Flow](#14-send-to-verbatim-flow)).

**For developers.** The plugin API and the local bridge protocol are
documented in the repository README and reference docs.

---

## 21. Glossary

- **Pocket / Hat / Block / Tag** — the four heading levels (Word Heading
  1–4).
- **Card** — a Tag plus its cite and body text.
- **Analytic** — standalone analysis with no card behind it.
- **Undertag** — a short annotation on a tag.
- **Cite mark** — the character style on an author's name and date.
- **Condense** — collapse a card's paragraphs into a tight block.
- **Pilcrow** — the small ¶ that marks an original paragraph break in a
  condensed card.
- **Shrink** — cycle a card's un-underlined text through smaller sizes.
- **Read mode** — a non-destructive way to read a doc that hides non-read-aloud
  content and locks editing.
- **Read-aloud content** — Tags, Cites, Analytics, and highlighted text:
  what read mode keeps and read-time counts.
- **Send-to-speech** — sending a card into your speech document.
- **Dropzone** — a holding shelf for cards you've set aside.
- **Send Doc** — a clean copy for sharing, with comments, analytics, and
  undertags stripped.
- **Quick Card** — a tagged, reusable snippet in your personal library.
- **Live view** — a read-only window onto another section of the *same*
  document; it always shows the source's current content.
- **Linked copy** — your own editable copy of a section (from another file or
  this document), kept linked to its source so you can refresh it and see when
  the original changes. *(Formerly called a "live zone.")*
- **Co-editing** — real-time collaborative editing of a shared document over the
  encrypted relay; join with a share code or an invitation.
- **Card numbering** — automatic, display-only numbering of cards and their
  sub-parts.
- **Flashcard** — a spaced-repetition study card anchored to evidence,
  stored only on your machine.
- **Anchor / unanchored / re-ground** — how a flashcard or note attaches
  to a span of text; an anchor that can't be found is unanchored until you
  re-ground it.
- **`.cmir` / `.docx`** — CardMirror's native format / the Word format
  for sharing.
- **Mod** — Ctrl on Windows/Linux, ⌘ on macOS.
