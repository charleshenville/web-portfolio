#!/usr/bin/env python3
"""
PreToolUse hook (Bash): refuse commands that would delete or move this
repo's irreplaceable or slow-to-rebuild data, which git does not keep
(it is gitignored, so `git checkout` cannot bring it back):

    backend/venv                    the Python env (torch, SAM 2, ...)
    backend/vidtrack/work           pipeline work: frames, roto masks, solves
    backend/vidtrack/checkpoints    SAM 2 / Video Depth Anything weights
    backend/vidtrack/roto           roto sessions
    backend/vidtrack/assets         source GLBs
    compositor-projects             compositor projects
    compositor-audio                sample breakdowns' audio
    public/mv                       published takes (video, depth, scans)
    quadtree-presets, manifolds-presets, bulbs-presets, fractalizer-presets,
    glyph-library                   the compositor's glyph sets

Blocked: rm / rmdir / unlink / trash / shred / mv (as the source) / find
-delete / rsync --delete aimed at one of them, something inside one, or a
folder that holds one (e.g. `rm -rf backend`), with any `cd` earlier in the
command followed; script one-liners (python -c, node -e, ...) that delete
and name one; `git clean` (anything but a dry run: it deletes untracked
files, and with -x/-X the ignored ones above); `git stash --all`.

If a deletion there is really wanted, the user can run it themselves.
"""
import json
import os
import re
import shlex
import sys

ROOT = os.path.realpath(os.path.join(os.path.dirname(__file__), "..", ".."))
PROTECTED = [
    "backend/venv",
    "backend/vidtrack/work",
    "backend/vidtrack/checkpoints",
    "backend/vidtrack/roto",
    "backend/vidtrack/assets",
    "compositor-projects",
    "compositor-audio",
    "public/mv",
    "quadtree-presets",
    "manifolds-presets",
    "bulbs-presets",
    "fractalizer-presets",
    "glyph-library",
]
PROT_ABS = [os.path.join(ROOT, p) for p in PROTECTED]

DELETERS = {"rm", "rmdir", "unlink", "trash", "shred", "srm"}
SCRIPTERS = {"python", "python3", "node", "perl", "ruby", "bash", "sh", "zsh"}
DELETE_CALLS = re.compile(r"rmtree|os\.remove|os\.unlink|os\.rmdir|unlinkSync|rmSync|rmdirSync|\.unlink\(|\brm\s+-|send2trash")


def deny(reason):
    print(json.dumps({
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": reason
            + " This folder holds data git cannot restore (see .claude/hooks/protect-data.py)."
            " Don't work around this; ask the user to do it themselves if it is really needed.",
        }
    }))
    sys.exit(0)


def hits(path):
    """The protected folder `path` would take with it, if any."""
    p = os.path.realpath(path.rstrip("/") or "/")
    for prot, abs_ in zip(PROTECTED, PROT_ABS):
        if p == abs_ or p.startswith(abs_ + os.sep) or abs_.startswith(p.rstrip(os.sep) + os.sep):
            return prot
    return None


def resolve(arg, cwd):
    arg = os.path.expanduser(os.path.expandvars(arg))
    # A glob deletes whatever it matches: judge the folder it is in.
    m = re.search(r"[*?\[]", arg)
    if m:
        arg = os.path.dirname(arg[: m.start()]) or "."
    return arg if os.path.isabs(arg) else os.path.join(cwd, arg)


def segments(cmd):
    """The command split at ; && || | and newlines, each as a list of words."""
    try:
        lex = shlex.shlex(cmd, posix=True, punctuation_chars=";&|\n")
        lex.whitespace_split = True
        words = list(lex)
    except ValueError:
        words = cmd.split()
    seg = []
    for w in words:
        if w and set(w) <= set(";&|\n"):
            if seg:
                yield seg
            seg = []
        else:
            seg.append(w)
    if seg:
        yield seg


def main():
    try:
        data = json.load(sys.stdin)
    except ValueError:
        return
    if data.get("tool_name") != "Bash":
        return
    cmd = (data.get("tool_input") or {}).get("command") or ""
    cwd = data.get("cwd") or os.getcwd()

    if re.search(r"\bgit\b[^;&|\n]*\bclean\b", cmd) and not re.search(r"\bclean\b[^;&|\n]*(\s-\w*n|--dry-run)", cmd):
        deny("Blocked `git clean`: it deletes untracked files, and with -x/-X every gitignored one (the venv, take work, projects).")
    if re.search(r"\bgit\b[^;&|\n]*\bstash\b[^;&|\n]*(\s-\w*a\b|--all)", cmd):
        deny("Blocked `git stash --all`: it takes the gitignored data (the venv, take work, projects) off disk.")

    for seg in segments(cmd):
        # Leading env assignments, sudo, command, xargs ... then the program.
        i = 0
        while i < len(seg) and (re.match(r"^\w+=", seg[i]) or seg[i] in ("sudo", "command", "builtin", "exec", "time", "nohup", "xargs", "env")):
            i += 1
        if i >= len(seg):
            continue
        prog = os.path.basename(seg[i])
        args = seg[i + 1:]
        if prog in ("cd", "pushd"):
            target = next((a for a in args if not a.startswith("-")), "~")
            cwd = resolve(target, cwd)
            continue
        targets = []
        if prog in DELETERS:
            targets = [a for a in args if not a.startswith("-")]
        elif prog == "mv":
            paths = [a for a in args if not a.startswith("-")]
            targets = paths[:-1]
        elif prog == "find" and ("-delete" in args or "-exec" in args and any(a in ("rm", "/bin/rm") for a in args)):
            targets = [a for a in args if not a.startswith("-") and not a.startswith("(")][:1] or ["."]
        elif prog == "rsync" and any(a.startswith("--delete") or a == "--remove-source-files" for a in args):
            targets = [a for a in args if not a.startswith("-")]
        elif prog == "git" and args[:1] == ["rm"]:
            targets = [a for a in args[1:] if not a.startswith("-")]
        elif re.sub(r"[\d.]+$", "", prog) in SCRIPTERS or prog.startswith("python"):
            text = " ".join(args)
            if DELETE_CALLS.search(text) and any(p.split("/")[-1] in text for p in PROTECTED):
                deny(f"Blocked a {prog} one-liner that deletes and names a protected data folder.")
            continue
        for t in targets:
            prot = hits(resolve(t, cwd))
            if prot:
                deny(f"Blocked `{prog}` on {t}: it would take {prot} with it.")


if __name__ == "__main__":
    main()
