# Quizki

A friendlier, Quizlet-style app built on **Anki's own open-source engine**.

Quizki uses the official `anki` Python package, the same Rust backend that runs
Anki desktop. Your decks are real Anki collections. Anki's spaced-repetition
scheduler (including FSRS if you turn it on in Anki), note types, media, `.apkg`
import/export and AnkiWeb sync all work exactly as they do in Anki.

## Start it

Double-click **`Start Quizki.bat`**. The first run installs what it needs, then
your browser opens at http://127.0.0.1:5173. Close the console window to quit.

(Manual way: `python -m venv .venv`, `.venv\Scripts\pip install -r requirements.txt`, `.venv\Scripts\python run.py`.)

## Sharing it (desktop apps)

| Platform | How to build | What you hand out |
|---|---|---|
| Windows | `packaging\build_windows.bat` | `dist\Quizki.exe`, one file of about 26 MB with no install needed |
| Mac | on a Mac: `bash packaging/build_mac.sh`, or the cloud build below | `dist/Quizki-mac-arm64.zip` (Apple Silicon) / `-x86_64.zip` (Intel) |

**Cloud build (no Mac needed):** push this folder to GitHub, then open
**Actions → Build Quizki apps → Run workflow**. A few minutes later, the run's
*Artifacts* section has the Windows .exe and both Mac versions.

The apps are unsigned (signing costs money: about $99/yr for Apple, more for Windows), so on first launch:
* **Windows:** "Windows protected your PC" → **More info → Run anyway**.
* **Mac:** unzip, drag Quizki to Applications, double-click. When macOS says it can't verify the app, open
  **System Settings → Privacy & Security**, scroll down, and click **Open Anyway**. You only do this once.

Every classmate gets their own private collection, streaks and progress. Share decks as `.apkg`
files (deck → More → Export), or through Quizlet-style text export.

## Web version (nothing to install)

The same app also runs as a website, for example `https://<your-github-name>.github.io/Quizki/`.
It works on phones too: on iPhone, tap **Share → Add to Home Screen** to get an app icon.

* The `.github/workflows/pages.yml` workflow publishes it whenever `static/` or `web/` changes.
  One-time setup: **Settings → Pages → Source: GitHub Actions**. GitHub Pages is free for public repos.
* Build it locally with `python web/build_site.py` (output in `site/`). To try it, run
  `python -m http.server` in the repo folder and open http://localhost:8000/site/.
* `web/sw.js` is a service worker that stands in for the Python server: it answers the page's `api/` and
  `media/` requests from the browser's own storage (IndexedDB), using `web/engine/`. That code covers rendering
  Anki templates, the scheduler (Anki's classic SM-2 with default options), and reading and writing `.apkg` files.
  It also caches the app so it opens offline.
* Each person's decks stay in their own browser, on that device. **Settings → Download a backup** saves
  everything (including Learn progress and streak days) as an `.apkg` that the web version, the desktop app and Anki can all open.
* **Profiles (optional):** Settings → Profile keeps the same progress on all your devices (web and desktop) with just a sync code,
  no email or password. It covers Learn, spaced review, study days and landscapes, but not the decks themselves: add the same
  decks on each device. It needs a small free Cloudflare server; see [sync-server/README.md](sync-server/README.md).
* Not in the web version: AnkiWeb sync (AnkiWeb doesn't accept requests from websites), FSRS, and custom deck options.

## What's inside

| Mode | What it does |
|---|---|
| 🎯 **Learn** | Quizlet-style rounds of 7. New cards start as **multiple choice**. Once you get a card right it becomes *familiar* and comes back as a **typed answer**. Get that right and it's *mastered*. Missed cards come back later in the same round. Typo-tolerant grading, plus an "Override: I was right" button. Options: multiple choice only, written only, answer with term or definition, round size. |
| 🃏 **Flashcards** | Flip cards (Space), sort into *Know it* / *Still learning*, then drill only the tough ones. |
| 🧠 **Spaced review** | Anki's real scheduler with friendly buttons (Forgot / Hard / Got it / Easy) that show the next interval, plus undo (Ctrl+Z). Reviews are saved to Anki's review log. |
| ⚡ **Match** | Pair terms and definitions against the clock. Wrong matches add 1 second, and your best time is saved per deck. |

**Streaks and fun:** a combo counter (🔥 → ⚡ → 🌈) with confetti that grows with your
streak, milestone banners at 3/5/10/15/20/30/50/100 in a row, synthesized sound
effects, a **daily streak** with a study heatmap, and a daily-goal ring that
celebrates when you hit it. Sound and animations can be turned off in Settings.

**Making decks:** a Quizlet-style editor (Tab out of the last box to add a card),
paste-import from Word/Excel/Quizlet (tab, comma, dash or colon separated), images
by paste or drag-and-drop, an optional reversed card, inline editing and search.

## Where your data lives

* Default collection: `%APPDATA%\Quizki\collection.anki2` on Windows, `~/Library/Application Support/Quizki/` on Mac
  (media goes in `collection.media` next to it). If you ran the source version with Microsoft Store Python, the first launch
  of the .exe copies your decks over from Store Python's hidden folder automatically.
* The app used to be called AnkiLearn. On first launch, Quizki moves an existing `AnkiLearn` data folder over to `Quizki`.
* Learn-mode progress and streak activity are stored in the collection's own config,
  so they sync through AnkiWeb with everything else. Anki ignores these keys.
* **Using your existing Anki decks:** either log in to AnkiWeb under Settings (recommended),
  or point *Collection file* at `%APPDATA%\Anki2\User 1\collection.anki2`. **Close Anki
  desktop first**, because both apps can't have the file open at the same time.
* Anything Quizki doesn't have a screen for (custom note types and card templates,
  deck option presets, FSRS tuning, add-ons, the full browser) still works: sync, or
  open the same collection in Anki desktop and it's all there.

## Project layout

```
run.py               starts the server and opens the browser
quizki/core.py    wrapper around anki.collection.Collection (scheduler, decks, sync, stats)
quizki/server.py  Flask JSON API + static file serving
static/              single-page frontend (no build step)
  app.js             router, home, deck, create/edit, settings, sync
  study.js           Learn, Flashcards, Spaced review, Match
  fx.js              confetti, combo streaks, banners, sounds
web/                 the web version (see "Web version" above)
  build_site.py      assembles site/ for GitHub Pages
  sw.js, boot.js     service worker + its start-up script
  engine/            in-browser storage, card rendering, scheduler, .apkg import/export
  vendor/            sql.js, JSZip, fzstd (MIT licensed)
```

## License note

Anki is licensed under AGPL-3.0, and this app links against it. That's fine for personal use.
If you distribute or host Quizki for others, it must be released under the AGPL too.
