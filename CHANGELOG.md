# Changelog

## 0.6.0 (2026-12-18)

- `/image` and `show_image` read a path as a shell would. A path under `~` opens the file in your home directory; before, `/image ~/shots/a.png` looked for `~/shots/a.png` inside the working directory and answered that it could not be read as an image. `/image` also takes a path in quotes, or with a backslash before each space; before, a quoted path was not taken for a file at all. `~user/…` stays as it is.

## 0.5.0 (2026-12-17)

- A picture Claude shows with `show_image` has a title: the tool asks for one, a few words on what the picture is. It is in the caption under the picture, in `/image list` and in the lightbox's header, and Claude is told to name a picture by number and title. Before, five pictures in a row were `image 1` to `image 5` and nothing said which was which. Titles come back on `--resume`; pictures you paste and the ones tools return have none.

## 0.4.0 (2026-12-16)

- Renamed: the mod is `images`, in the marketplace `claude-images`. It continues STiXzoOR/claude-inline-images 0.3.0.
- Claude is told you see the images. A section of the system prompt says they are drawn in the transcript and numbered; before, Claude could answer that it had no way to show one.
- A tool, `show_image`, with which Claude shows you an image file under its call without reading it. It comes back on `--resume`.
- Inside tmux and over ssh, a picture whose PNG is past 2 MiB is sent as a smaller PNG of the whole picture instead of the 480-pixel copy.
- The lightbox takes the arrows, vim's `h` `j` `k` `l`, `+`, `-` and `0` with no click on the picture: left and right step through the pictures at fit and pan once zoomed in.
- Zooming and panning answer at once: the part in view is drawn from the small pixel copy, blurred, while ImageMagick makes the sharp crop, which then takes its place. Before, nothing moved until the crop and the navigator were both made.
- A letter the lightbox has no use for no longer lands in the prompt and takes the keyboard away.
- The navigator follows the zoom: it is drawn at every step from the small pixel copy, with no program run. Before, ImageMagick made it after the crop, so its box trailed the view, and inside tmux it was not drawn at all (it was sent as a file name).
- The lightbox removes its crops when it closes. Each zoom or pan step wrote about 2 MB that stayed for a week.
- The file a pasted image is written to for decoding is removed once decoded.
- `/image <path>` opens an image file in the lightbox.
- The lightbox looks tidier: the picture is centred in its room, the zoom is in Claude's orange once in, the keys are one centred row that drops its last entries where the pane is narrow, and `sharpening…` shows while a crop is made.
- The cache directory is readable by you alone (mode 700).
- A decode that runs out of time no longer turns ImageMagick off for the rest of the session.
- Needs Claude Code 2.1.333 or later, for the key hook and for removing files.
- The hooks module is split by job: `decode`, `catalog`, `draw`, `rows`, `pane`, with `register` holding only the hooks.

## 0.3.0 (2026-11-19)

- A lightbox. `/image N`, `/image` for the latest, or a click on a picture's caption opens it in a pane: step through the conversation's pictures, zoom up to 8×, pan, or hand one to the system viewer.
- Mouse and trackpad: the wheel zooms toward the pointer. With real pixels, a drag pans, and a click gives the picture the keyboard for ← → (step) and + − (zoom). Clicks need Claude Code's fullscreen layout (`/tui fullscreen`).
- Keys that work with no click: `n` `p` step, `z` `x` zoom, `w` `a` `s` `d` pan, `f` or `0` fit, `v` the system viewer, `q` or Esc close.
- Zoom crops the original picture with ImageMagick, so detail holds up as you zoom in. Past the picture's own resolution, crops are enlarged by nearest neighbour, so pixels stay sharp squares instead of the terminal's blur.
- While zoomed in, a navigator in the corner shows the whole picture with the part in view boxed.
- A strip of thumbnails runs along the bottom, the open one framed in Claude's orange; click one to open it. A short pane shows numbers instead.
- The pane matches Claude Code's own: the terminal's background, a `✕ close` button, one dim line of keys.
- Zooming makes one crop at a time, always for the latest view, and keeps the last sharp view on screen meanwhile. A crop that fails is tried again.
- `/image list` lists the pictures; before, a bare `/image` did.
- Pictures you send while Claude is working now draw too. Claude Code stores a message sent mid-turn as text alone, so the mod reads its pictures as it is submitted.

## 0.2.3 (2026-11-19)

- The mod moved to `plugins/inline-images/`, so the screenshots and docs in this repository no longer download with it. The install line is unchanged.
- The README no longer asks for `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS`: mods are on by default since Claude Code 2.1.287, which ignores it.
- CI runs the mod's tests on Linux and macOS, against Claude Code 2.1.311 and the latest release. The README now names 2.1.311 as the minimum.

## 0.2.2 (2026-11-19)

- Over ssh and inside tmux, the mod sends the picture's bytes instead of a file path. A terminal on another machine, such as a plain `ssh` tab attached to the same tmux session, drew a blank box where the picture should be. Past the 2 MiB an `Image` takes, it sends the 480-pixel copy instead.

## 0.2.1 (2026-11-19)

- Pasted images decode with ImageMagick 7.1.2 and later, which refuse `inline:-` (a data URI on stdin). The bytes go through a file first.

## 0.2.0 (2026-10)

- Images you paste, images tools return and files sent with `SendUserFile`, drawn under their rows, as real pixels or block symbols, and again on `--resume`.
- `/image N` opens one at full size.
