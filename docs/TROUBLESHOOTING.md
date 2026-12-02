# Troubleshooting

Start with `yunuspi doctor`. It prints the YunusPi version and platform, then lists the programs the tools use as ready or missing with the install line for this system (`apt`, `dnf`, `pacman`, `brew` or `winget`). It also names provider keys that are set without printing their values and reports whether commands are isolated. `yunuspi doctor --json` prints the same report as data and `--brief` prints only what is missing. The installer ends with the brief form. See the [installation guide](INSTALL.md).

## A provider keeps answering 429 or 503

These are cooldown-class errors. The harness retries them inside a two-minute window. Between attempts it waits the time the provider asks for, or up to 25 seconds when the provider names none. If the provider keeps returning the error for the whole window, the error message ends with `paused: <provider> kept answering with this error for 2 minutes; send a message to retry`. The session waits; send a message to try again. A cooldown longer than the remaining retry budget pauses with the same instruction. The retry boundary does not apply to other errors, which use the ordinary retry limit. Check the provider's status and quota before sending more work.

## A session stopped in the middle of a tool call

The unfinished call is closed at its place in the history with the outcome the harness recorded: started and possibly effective, never started, or unknown for an older session. The agent is told to check the real state before retrying, and no tool is rerun on its own. The desktop offers **Continue turn** after an interrupted turn. See [sessions and recovery](SESSIONS-AND-RECOVERY.md).

## Edits on Python or Markdown files appear slow

With context injection on, `pyright` for `.py` files and `markdownlint` for `.md` files run in the background, one per file. Their findings arrive at the end of the turn; the turn waits up to eight seconds for them. To wait for them inside the edit result instead, set `PI_LENS_SLOW_RUNNERS=blocking`.

## The desktop misbehaves

The desktop writes `diagnostics.log` in its user-data folder, normally `~/.config/YunusPi` on Linux. **Settings → Workspace data → Open folder** opens it. The log records each start with the Electron and Node versions, uncaught errors, a window that stops responding, a renderer that exits and renderer errors. Strings that look like keys, tokens or passwords are masked and the home folder is shortened to `~` before a line is written, and the file is rotated once at 512 KiB. If a window's renderer stops, the window reloads once and reattaches to its sessions; a second failure shows "YunusPi window did not recover."

## A Linux-only tool is refused

`sandbox_run` and `computer_use` need Linux. Windows has no command sandbox, so commands run directly there and a command naming the harness folder is refused; use WSL2 for the isolated runtime. See [platform support](PLATFORMS.md) and [computer use](COMPUTER-USE.md).

## Where logs are

Session transcripts stay in the session store and are private. Desktop trouble goes to `diagnostics.log` in the user-data folder. A failed update or installer failure reports its reason in the terminal and keeps the previous installation for rollback. Never attach a live transcript, settings file or private log to a public issue; session files and logs remain outside the public checkout.
