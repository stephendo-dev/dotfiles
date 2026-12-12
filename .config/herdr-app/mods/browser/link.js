// Cmd-click on an http(s) URL in a local terminal opens it in terminal-browser
// in a pane to the right of the clicked one. Remote terminals fall through to
// Herdr's default opener.
//
// Herdr sets TERM_PROGRAM=ghostty (it uses Ghostty's terminal engine), which makes
// terminal-browser try to script a Ghostty window. Dropping those variables makes it
// render in its own pane with the kitty graphics protocol instead.

import { run } from "herdr";

const BROWSER = ["env", "-u", "TERM_PROGRAM", "-u", "TERM_PROGRAM_VERSION", "-u", "GHOSTTY_RESOURCES_DIR", "terminal-browser", "open"];

export async function handleLink({ link, source }) {
  if (link.kind !== "url" || source.machine) return "pass";
  const argv = [...BROWSER, link.url];
  if (source.pane) {
    run("pane.split", { direction: "right", pane: source.pane, argv });
  } else {
    run("terminal.open", { argv, place: "right", name: "Browser" });
  }
  return "handled";
}
