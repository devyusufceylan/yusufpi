/**
 * A terminal launch with flags but nothing to run. The terminal frontend is
 * retired, so such a launch lands in print mode without a prompt and used to
 * exit 0 without a word.
 */
export function emptyLaunchHint({ appMode, hasPrompt, stdinIsTTY }) {
    if (appMode !== "print" || hasPrompt || !stdinIsTTY) return undefined;
    return [
        "Nothing to run: this launch has flags but no prompt, and YunusPi no longer has a terminal interface.",
        "  yunuspi                   open the desktop app",
        "  yunuspi -p \"<prompt>\"     run one prompt here and print the answer",
        "  yunuspi --mode rpc        drive a session from another program",
    ].join("\n");
}
