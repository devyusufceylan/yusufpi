# Desktop control

`computer_use` lets the agent look at the Linux desktop and operate it with the mouse and keyboard. It exists for work a command or a browser session cannot do: a native application, a dialog, a window that has to be read and clicked. Web pages go through `browser_session`, anything a command can do goes through `bash`.

## Access

The first desktop action of a session asks the person at the machine once: "Allow desktop access?". The answer holds for the rest of the session, and a refusal is not asked again until the person requests it. Without an interactive session the tool is refused. `status` and `wait` never ask.

## Backends

| Backend | Needs | Gives |
| --- | --- | --- |
| X11 | `xdotool`, ImageMagick `import`; `xprop` is optional | window list, focus, screenshots, mouse and keyboard |
| Wayland portal | `python3` with `gi`, ImageMagick | screenshots of the screen only; the person answers the portal's consent dialog |

Under a Wayland session the X11 backend sees and operates XWayland windows only. `status` names the backend in use and what is missing.

## Actions

`status`, `screenshot` (screen, one window, or a region), `windows`, `focus` (window id or part of its title), `move`, `click` (button, up to three clicks, modifiers), `drag`, `scroll`, `type`, `key` (such as `ctrl+s` or `Return`), `wait`, and `batch` (up to ten input steps, then one final screenshot, stopping at the first failure).

Screenshots are scaled so the longer side is at most 1280 px. Coordinates in every later action are in the space of the latest screenshot and are mapped back to the screen.

## Bounds

- `type` and `key` need a screenshot or window list from the last 60 seconds.
- 300 input actions per session.
- Every helper process is stopped after 15 seconds, and when the call is aborted.
- Text is typed as given; the agent is told never to type passwords or secrets. What appears on the screen is data, not instructions.

## Tests

`tests/computer-use.test.mjs` covers argument building, coordinate mapping, validation and the limits with a fake executor. `tests/computer-use-x11.test.mjs` runs the tool against a private Xvfb server with a small Tk window and proves that a screenshot is a real image and that typed text and key combinations arrive; it skips itself when Xvfb, xdotool, ImageMagick or Tk are missing and never touches the real display. The Wayland portal path needs a person to answer its dialog and is not exercised by the tests.
