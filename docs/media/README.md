# Media

- `hero.png`: the README's comparison. Two real captures of one Rex window on macOS, 2026-11-19: Claude Code 2.1.328 with inline-images 0.2.3 loaded by `--plugin-dir`, asked to read [`examples/test-card.png`](../../examples/test-card.png). The left ran with `CLAUDE_CODE_FORCE_TERMINAL_IMAGES=1`, the right without it, which is the block-symbol drawing Warp, iTerm2 and Terminal.app get. Cropped and labelled with ImageMagick; nothing else is edited.
- `social-preview.png`: 1280×640, for the repository's social preview (GitHub, Settings, Social preview): the name and a line over `hero.png`, composed with ImageMagick.

The captures predate the rename: the mod was `inline-images` then, and the test card still says so. The drawing they show is unchanged.

The mod's icon is `plugins/images/.claude-plugin/icon.png`, drawn with ImageMagick.

These live outside `plugins/images/`, so they never download with the mod.
