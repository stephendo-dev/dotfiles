// keyhub: an invisible command router that lives in the layout's 8px "work-bottom" strip.
// keys.json sends "keyhub.<command>"; this copy must stay shown for them to arrive.
//   changes    Cmd-Shift-G  show/hide the side panel on the Changes view
//   vscode     Cmd-Shift-O  open the focused terminal's folder in VS Code
//   linesup    Alt-Up       scroll the terminal view up 3 lines
//   linesdown  Alt-Down     scroll it down 3 lines
//   top        Cmd-Up       jump to the oldest history
//   bottom     Cmd-Down     back to the live screen
//   copymode   Ctrl-A       prefix: next key "[" starts copy mode (mods/copymode)
// Full-screen programs (Claude Code, Carbonyl, vim) run on the alternate screen, which
// has no history for Herdr to scroll; there the keys go to the program instead:
// PageUp/PageDown for the line scrolls, Ctrl-Home/Ctrl-End for top and bottom.

import { View, div } from "gpui-kit";
import { checking, exec, focused, home, layout, nextCommand, notify, openOverlay, panes, run } from "herdr";

function findNode(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const hit = findNode(child, id);
    if (hit) return hit;
  }
  return null;
}

function toggleChanges() {
  const tree = layout();
  const panel = findNode(tree, "panel");
  const body = findNode(tree, "panel-body");
  if (panel && !panel.hidden && body?.active === "changes") {
    run("layout.hide", { id: "panel" });
  } else {
    run("layout.select", { stack: "panel-body", child: "changes" });
    run("layout.show", { id: "panel" });
  }
}

async function openInVSCode() {
  const dir = focused()?.cwd ?? home();
  try {
    await exec("code", [dir]);
  } catch (err) {
    notify({ title: "Could not open VS Code", body: String(err), level: "error" });
  }
}

// True when the focused terminal shows the alternate screen (no Herdr history to scroll).
function onAltScreen() {
  const f = focused();
  if (!f?.terminal) return false;
  const pane = panes().find((p) => p.pane === f.pane);
  return pane ? pane.scroll == null : false;
}

function scroll(args, programKey) {
  if (onAltScreen()) return run("terminal.send_key", { keys: programKey });
  return run("terminal.scroll", args);
}

// Prefix key (keys.json "ctrl-a": "keyhub.copymode"): a small overlay takes the keyboard for the next key.
// `[` starts copy mode, ctrl-a sends a real ctrl-a to the program, anything else leaves. See mods/copymode.
function copyMode() {
  const f = focused();
  if (!f?.terminal) return;
  openOverlay({ mod: "copymode", kind: "popup", frame: "none", width: 800, height: 66, at: { x: 180, y: 52 }, props: { terminal: f.terminal, pane: f.pane } });
}

const COMMANDS = {
  copymode: copyMode,
  changes: toggleChanges,
  vscode: openInVSCode,
  linesup: () => scroll({ lines: -3 }, "pageup"),
  linesdown: () => scroll({ lines: 3 }, "pagedown"),
  top: () => scroll({ to: "top" }, "ctrl-home"),
  bottom: () => scroll({ to: "bottom" }, "ctrl-end"),
};

export default class KeyHub extends View {
  init(_props, cx) {
    if (checking()) return;
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand();
        try {
          await COMMANDS[command]?.();
        } catch (err) {
          notify({ title: `keyhub.${command} failed`, body: String(err), level: "error" });
        }
      }
    });
  }

  render() {
    return div().id("keyhub").size_full();
  }
}
