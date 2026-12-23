# Notes for Claude

## Never delete these (gitignored, so git can't bring them back)

- `backend/venv` (the Python env: torch, SAM 2)
- `backend/vidtrack/work` (take frames, roto masks, solves)
- `backend/vidtrack/checkpoints`, `backend/vidtrack/roto`, `backend/vidtrack/assets`
- `compositor-projects`, `compositor-audio`
- `public/mv` (published takes)
- `quadtree-presets`, `manifolds-presets`, `bulbs-presets`, `fractalizer-presets`
- `glyph-library` (the compositor's glyph sets)

Don't clean, prune or "tidy" them: no `rm`, `mv`, `find -delete` or `git clean` on them or a folder holding them, not even caches inside them. Disk space is not a reason to.
A hook (`.claude/hooks/protect-data.py`, set in `.claude/settings.json`) blocks this. If it blocks something, ask the user; don't work around it.
