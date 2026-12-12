// Copy mode, vi style, behind a prefix key. Opened by keyhub (keys.json terminal: "ctrl-a": "keyhub.copymode") as a
// small popup that takes the keyboard, so plain keys work while it shows, and it names the mode.
//   prefix      : `[` starts copy mode;  ctrl-a sends a real ctrl-a to the program;  esc or any other key leaves
//   cursor      : a blinking cursor, first where the program's cursor is. h j k l (or arrows) move it, u d page,
//                 w b next and previous word, a e line start and end, g G top and bottom of the history (in a full-screen program the view jumps there too), v starts the selection at the cursor
//   select      : the same keys move the end of the selection; y or enter copies; v again goes back to the cursor
//   lines       : yy (cursor state) or Y (either state) copies whole lines: the cursor's line, or every line the selection touches;
//                 y{count}j / y{count}k (cursor state) copies the cursor's line and count lines below / above (yj, yk: one)
//   copied      : y or enter always copies; a green splash names what the clipboard holds now (lines, characters, the start
//                 of the text) for SPLASH_MS (0.25 s), then the mode leaves. Any key leaves at once. y in the
//                 cursor state only says to press v first. The cursor is one steady cell, never a whole row.
//   scroll      : ctrl-y / ctrl-b up, ctrl-e / ctrl-f down (3 lines, or PAGE_LINES lines, one by one, smooth); the cursor and
//                 the selection stay on the same text. In a full-screen program (Claude Code) each line is an alt-up / alt-down
//                 key (bound in ~/.claude/keybindings.json); else Herdr scrolls its own view.
//   q or esc leaves without copying. A click outside the popup leaves too.
// On the alternate screen (Claude Code fullscreen, an editor, a pager) there is no history: only the screen can be reached.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, exec, props, closeOverlay, panes, terminals, terminalRows, theme } from "herdr";

const DIRECTION = {
  h: "left", left: "left", l: "right", right: "right", k: "up", up: "up", j: "down", down: "down",
  u: "page_up", "ctrl-u": "page_up", d: "page_down", "ctrl-d": "page_down",
  a: "line_start", "0": "line_start", e: "line_end", "$": "line_end", "shift-4": "line_end",
  g: "home", "shift-g": "end", G: "end",
  w: "word_next", b: "word_prev",
};

const SPLASH_MS = 250; // how long the COPIED splash shows before the popup closes
const DEBUG = false; // true: one line per step in LOG, to find where copy mode stops (each line starts a shell, so it is slow)
const LOG = "/tmp/copymode.log";
const log = (m) => { if (!DEBUG) return; try { exec("sh", ["-c", 'printf "%s %s\\n" "$(date +%T)" "$1" >> "$2"', "x", String(m), LOG]).catch(() => {}); } catch (_) {} };

// Scroll the view only, the cursor and the selection stay where they are (terminal.scroll: negative lines go up).
const PAGE_LINES = 10; // ctrl-b / ctrl-f: a page is this many lines, sent quickly one by one so the eye can follow
const STEP_MS = 40; // between two single-line keys sent to the program
const MAX_BACKLOG = 40;
const SCROLL = { "ctrl-y": -3, "ctrl-e": 3, "ctrl-b": -PAGE_LINES, "ctrl-f": PAGE_LINES }; // lines; negative = the view goes up
// In a full-screen program (Claude Code): a line step sends alt-up / alt-down, which ~/.claude/keybindings.json binds to
// scroll:lineUp / scroll:lineDown (one line each); a page step sends PageUp / PageDown (half a screen).

export default class CopyMode extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.term = props()?.terminal;
    log("copymode: init term=" + this.term);
    this.st = "prefix"; // prefix | cursor | select
    this.row = 0;
    this.col = 0;
    this.idle = Date.now();
    this.splash = null; // set by copy(): what was copied, shown for a moment
    cx.spawn(async (cx) => {
      while (!this.closed) {
        await cx.sleep(350);
        if (this.closed) break;
        if (Date.now() - this.idle > 60000) { this.leave(); break; } // forgotten: leave after a minute
      }
    });
  }

  close() {
    this.closed = true;
    if (this.st !== "prefix") this.sel("terminal.clear_selection", {});
  }

  leave() {
    if (this.closed) return;
    this.closed = true;
    if (this.st !== "prefix") this.sel("terminal.clear_selection", {});
    closeOverlay(props()?.overlay);
  }

  sel(command, args) { try { run(command, { terminal: this.term, ...args }); log("copymode: run " + command + " " + JSON.stringify(args)); } catch (err) { log("copymode: run " + command + " FAILED " + err); } }
  show() { // the cell under the cursor; in the select state every cell from where v was pressed (the anchor) to the cursor
    const at = this.st === "select" && this.anchor ? this.anchor : { row: this.row, col: this.col };
    this.sel("terminal.select", { at, to: { row: this.row, col: this.col } });
  }
  selection() { return terminals().find((t) => t.terminal === this.term)?.selection ?? null; }

  // The rows the cursor can reach: the history and the screen, or on the alternate screen the screen alone.
  scroll() {
    const total = terminalRows(this.term, 0, 1)?.total ?? 0;
    return panes().find((p) => p.terminal === this.term)?.scroll ?? (total ? { total, offset: 0, len: total } : null);
  }

  // The first column of a row that has a letter or a digit, or -1 (a blank row, a box line).
  textCol(row) {
    const cells = terminalRows(this.term, row, 1)?.rows[0]?.cells ?? [];
    return cells.findIndex((c) => /[\p{L}\p{N}]/u.test(c.text));
  }

  // A row the cursor can start on: it has text that begins in the left half. A right-aligned row, such as
  // Claude Code's token counter above the input ("      59599 tokens"), is status, not content.
  startable(row) {
    const col = this.textCol(row);
    return col >= 0 && col < this.rowLen(row) / 2;
  }

  // The cursor starts on the last line of text above the program's cursor (above the chat input), at its first letter.
  async start(cx) {
    log("copymode: start");
    this.sel("terminal.select", {}); // one cell at the program's cursor
    await cx.sleep(80);
    const end = this.selection()?.end, sc = this.scroll();
    let row = Math.max(0, (end?.row ?? (sc ? sc.offset + sc.len - 1 : 0)) - 1);
    for (let n = 0; n < 60 && row > 0 && !this.startable(row); n++) row--;
    this.row = row;
    this.col = Math.max(0, this.textCol(row));
    this.st = "cursor";
    this.before = exec("pbpaste", []).then((r) => r?.stdout ?? "", () => ""); // read now, so y does not wait for it
    log("copymode: cursor row=" + this.row + " col=" + this.col);
    this.show();
    cx.notify();
  }

  // y or enter in the select state: copy, then show what the clipboard holds now. The copy always runs; the splash
  // reads the clipboard (pbpaste), so it tells the truth about what was copied and does not depend on reading the selection.
  async copy(cx) {
    log("copymode: copy begins");
    this.st = "copied"; // keys are ignored until the splash exists
    const clip = async () => (await exec("pbpaste", []).catch(() => null))?.stdout ?? "";
    const before = await (this.before ?? clip()); // read when copy mode started
    try { run("terminal.copy", {}); log("copymode: run terminal.copy"); } catch (err) { log("copymode: terminal.copy FAILED " + err); } // takes no terminal argument: it copies the focused one
    let text = await clip();
    for (let n = 0; n < 4 && text === before; n++) { await cx.sleep(20); text = await clip(); } // the copy may land a moment later
    log("copymode: clipboard before=" + before.length + " after=" + text.length);
    const lines = text.replace(/\n+$/, "").split("\n");
    const first = (lines.find((l) => l.trim() !== "") ?? "").trim().slice(0, 90);
    this.splash = text === "" ? { ok: false, head: "NOTHING COPIED", detail: "the clipboard is empty: press v, move, then y", first: "" }
      : text === before ? { ok: false, head: "NOT COPIED", detail: "the clipboard has the same text as before", first }
      : { ok: true, head: "COPIED", detail: `${lines.length} line(s) · ${text.length} characters`, first };
    this.idle = Date.now();
    cx.notify();
    await cx.sleep(SPLASH_MS); // short, so the chat gets the keyboard back fast
    this.leave();
  }

  // yy / Y: select whole rows (the cursor's row, or in the select state every row from the anchor to the cursor)
  // in line mode, then copy them like y does.
  // `rows` ({ from, to }) names the rows instead: y{count}j / y{count}k.
  async yankLines(cx, rows) {
    const a = this.st === "select" && this.anchor ? this.anchor.row : this.row;
    const last = Math.max(0, (this.scroll()?.total ?? 1) - 1);
    const from = Math.max(0, rows ? rows.from : Math.min(a, this.row)), to = Math.min(last, rows ? rows.to : Math.max(a, this.row));
    this.sel("terminal.select", { at: { row: from, col: 0 }, to: { row: to, col: 0 }, mode: "line" });
    await cx.sleep(30);
    return this.copy(cx);
  }

  // The text of a screen row (a full-screen program: the screen is all there is), to find it again after a scroll.
  rowText(row) {
    return (terminalRows(this.term, row, 1)?.rows[0]?.cells ?? []).map((c) => (c.text === "" ? " " : c.text)).join("").trimEnd();
  }

  // Scroll the view `n` lines (negative = up) and leave the cursor and the selection on the same TEXT.
  // A full-screen program (Claude Code, an editor) has its own scroll: Herdr has no history for it (PaneInfo.scroll is
  // null on the alternate screen), so single-line keys go to it (alt-up / alt-down, bound in ~/.claude/keybindings.json),
  // one every STEP_MS from one worker, so a held key is smooth and keys do not arrive together. When the worker has
  // sent them all, the cursor (and the anchor) are searched again on the screen by their text, so a scroll that
  // stopped at the top or the bottom does not leave them on other text. Herdr's own view keeps rows by absolute number.
  scrollLines(n, cx) {
    const alt = (panes().find((p) => p.terminal === this.term)?.scroll ?? null) === null;
    if (!alt) { try { run("terminal.scroll", { terminal: this.term, lines: n }); } catch (err) { log("copymode: scroll FAILED " + err); } return; }
    if (!this.working) { // a new burst: remember what is under the cursor and the anchor
      this.mark = { cursor: { row: this.row, text: this.rowText(this.row) }, anchor: this.anchor ? { row: this.anchor.row, text: this.rowText(this.anchor.row) } : null };
      this.shift = 0;
    }
    this.pend = Math.max(-MAX_BACKLOG, Math.min(MAX_BACKLOG, (this.pend ?? 0) + n));
    if (this.working) return;
    this.working = true;
    cx.spawn(async (cx) => {
      try {
        while (this.pend && !this.closed) {
          const up = this.pend < 0;
          run("terminal.send_key", { terminal: this.term, keys: up ? "alt-up" : "alt-down" });
          this.pend += up ? 1 : -1;
          this.shift += up ? 1 : -1; // the view goes up: the text goes down the screen
          await cx.sleep(STEP_MS);
        }
        if (this.closed) return;
        await cx.sleep(120); // let the program draw the last line
        this.relocate();
        log("copymode: scrolled, cursor row=" + this.row);
        cx.notify();
      } finally { this.working = false; this.pend = 0; }
    });
  }

  // Put the cursor and the anchor back on their text: the row with the same text nearest to where the scroll moved it,
  // or, for a blank row or text that left the screen, the moved row held inside the screen.
  relocate() {
    const total = terminalRows(this.term, 0, 1)?.total ?? 0;
    if (!total) return;
    const rows = (terminalRows(this.term, 0, Math.min(128, total))?.rows ?? []).map((r) => r.cells.map((c) => (c.text === "" ? " " : c.text)).join("").trimEnd());
    const fix = (m) => {
      const expect = Math.max(0, Math.min(total - 1, m.row + this.shift));
      if (m.text.trim() === "") return expect;
      let best = -1;
      rows.forEach((t, r) => { if (t === m.text && (best < 0 || Math.abs(r - expect) < Math.abs(best - expect))) best = r; });
      return best < 0 ? expect : best;
    };
    this.row = fix(this.mark.cursor);
    if (this.mark.anchor && this.anchor) this.anchor = { row: fix(this.mark.anchor), col: this.anchor.col };
    this.show();
  }

  moveTo(sc, row, col) {
    row = Math.max(0, Math.min(sc.total - 1, row));
    const cells = terminalRows(this.term, row, 1)?.rows[0]?.cells ?? [];
    col = col === Infinity ? Math.max(0, cells.findLastIndex((c) => c.text !== "")) : Math.max(0, Math.min(Math.max(0, cells.length - 1), col));
    this.row = row;
    this.col = col;
    this.show();
  }

  // Words, as in vi: a run of letters, digits and _, or a run of other signs; blanks and row ends separate them.
  cls(row, col) {
    const t = (terminalRows(this.term, row, 1)?.rows[0]?.cells ?? [])[col]?.text ?? "";
    return t.trim() === "" ? 0 : /[\p{L}\p{N}_]/u.test(t) ? 1 : 2;
  }
  rowLen(row) { return terminalRows(this.term, row, 1)?.rows[0]?.cells.length ?? 0; }

  // w: the start of the next word (it may be on a later row).
  wordNext(sc) {
    let { row, col } = this;
    const c0 = this.cls(row, col);
    if (c0 !== 0) while (col < this.rowLen(row) && this.cls(row, col) === c0) col++;
    while (row < sc.total) {
      if (col >= this.rowLen(row)) { row++; col = 0; continue; }
      if (this.cls(row, col) !== 0) return { row, col };
      col++;
    }
    return { row: this.row, col: this.col }; // no word after the cursor: stay
  }

  // b: the start of the word before the cursor, or of the current word when the cursor is inside it (it may be on an earlier row).
  wordPrev() {
    let { row, col } = this;
    const back = () => { if (col > 0) col--; else { row--; col = Math.max(0, this.rowLen(row) - 1); } };
    if (row === 0 && col === 0) return { row, col };
    back();
    while (row >= 0 && (this.rowLen(row) === 0 || this.cls(row, col) === 0)) {
      if (row === 0 && col === 0) return { row: 0, col: 0 };
      back();
    }
    if (row < 0) return { row: this.row, col: this.col };
    const c = this.cls(row, col);
    while (col > 0 && this.cls(row, col - 1) === c) col--;
    return { row, col };
  }

  moveCursor(direction, sc) {
    const { row, col } = this;
    if (direction === "left") this.moveTo(sc, row, col - 1);
    else if (direction === "right") this.moveTo(sc, row, col + 1);
    else if (direction === "up") this.moveTo(sc, row - 1, col);
    else if (direction === "down") this.moveTo(sc, row + 1, col);
    else if (direction === "page_up") this.moveTo(sc, row - sc.len, col);
    else if (direction === "page_down") this.moveTo(sc, row + sc.len, col);
    else if (direction === "line_start") this.moveTo(sc, row, 0);
    else if (direction === "line_end") this.moveTo(sc, row, Infinity);
    else if (direction === "word_next") { const to = this.wordNext(sc); this.moveTo(sc, to.row, to.col); }
    else if (direction === "word_prev") { const to = this.wordPrev(); this.moveTo(sc, to.row, to.col); }
    else if (direction === "home") this.moveTo(sc, 0, col);
    else if (direction === "end") this.moveTo(sc, sc.total - 1, col);
  }

  key(e, cx) {
    const k = e.keystroke;
    log("copymode: key=" + k + " state=" + this.st);
    this.idle = Date.now();
    this.note = null;
    const afterY = this.pendingY; // a first y in the cursor state waits for a second one (yy)
    this.pendingY = false;
    if (this.st === "prefix") {
      if (k === "[") cx.spawn(async (cx) => this.start(cx));
      else if (k === "ctrl-a") { this.sel("terminal.send_key", { keys: "ctrl-a" }); this.leave(); }
      else this.leave();
      return;
    }
    if (k === "escape" || k === "q") { this.leave(); return; }
    if (this.st === "copied") { if (this.splash) this.leave(); return; } // the splash shows: any key leaves, none while it is being made
    if (afterY && this.st === "cursor") { // after a y: digits build a count, then j or k copies that many more lines
      if (/^[1-9]$/.test(k) || (k === "0" && this.yCount)) {
        this.yCount = (this.yCount ?? "") + k;
        this.pendingY = true;
        this.note = `y${this.yCount}: j copies down, k copies up · esc cancels`;
        cx.notify();
        return;
      }
      const n = Number(this.yCount || 1);
      this.yCount = "";
      if (k === "j" || k === "down") { cx.spawn(async (cx) => this.yankLines(cx, { from: this.row, to: this.row + n })); return; }
      if (k === "k" || k === "up") { cx.spawn(async (cx) => this.yankLines(cx, { from: this.row - n, to: this.row })); return; }
    }
    this.yCount = "";
    if (k === "shift-y" || k === "Y") { cx.spawn(async (cx) => this.yankLines(cx)); return; } // Y: whole line(s)
    if (k === "y" && this.st === "cursor") { // yy: the line under the cursor
      if (afterY) cx.spawn(async (cx) => this.yankLines(cx));
      else { this.pendingY = true; this.note = "y again (or Y) copies this line · y3j / y3k copies 4 lines · v selects"; cx.notify(); }
      return;
    }
    if (k === "y" || k === "enter") {
      if (this.st === "cursor") { this.note = "press v first, move with h j k l, then y · yy or Y copies the line · y3j copies 4 lines"; cx.notify(); } // nothing is selected yet
      else cx.spawn(async (cx) => this.copy(cx));
      return;
    }
    if (k === "v" && this.st === "select") { // v again: back to the cursor, where it is now; nothing is copied
      this.st = "cursor";
      this.anchor = null;
      this.show();
      cx.notify();
      return;
    }
    if (k === "v" && this.st === "cursor") {
      this.st = "select";
      this.anchor = { row: this.row, col: this.col };
      this.show(); // the blink may have it hidden: the selection starts at the cursor
      cx.notify();
      return;
    }
    if (SCROLL[k]) { this.scrollLines(SCROLL[k], cx); return; }
    if (k === "g" || k === "shift-g" || k === "G") { // top / bottom: in a full-screen program the view jumps too (ctrl-home / ctrl-end)
      const alt = (panes().find((p) => p.terminal === this.term)?.scroll ?? null) === null;
      if (alt) { this.pend = 0; run("terminal.send_key", { terminal: this.term, keys: k === "g" ? "ctrl-home" : "ctrl-end" }); }
    }
    const direction = DIRECTION[k];
    if (!direction) return;
    const sc = this.scroll(); // both states move the cursor; in select, show() draws anchor to cursor with exact endpoints
    if (sc) this.moveCursor(direction, sc);
    cx.notify();
  }

  // The line under the cursor, with the cursor's letter marked, so the place is clear even when the terminal is busy.
  preview() {
    if (this.st === "prefix" || this.st === "copied") return null;
    const at = { row: this.row, col: this.col };
    const text = (terminalRows(this.term, at.row, 1)?.rows[0]?.cells ?? []).map((c) => (c.text === "" ? " " : c.text));
    return {
      row: at.row + 1,
      before: text.slice(Math.max(0, at.col - 36), at.col).join(""),
      ch: text[at.col] ?? " ",
      after: text.slice(at.col + 1, at.col + 70).join("").trimEnd(),
    };
  }

  render() {
    const t = theme();
    const sp = this.st === "copied" ? this.splash : null; // the splash: green and loud when it copied, plain when it did not
    const accent = sp ? (sp.ok ? t.done : t.blocked) : t.solid;
    const ink = sp ? t.background : t.solid_foreground;
    const label = sp ? sp.head : { prefix: "PREFIX", cursor: "COPY · CURSOR", select: "COPY · SELECT", copied: "COPYING…" }[this.st];
    const hint = sp ? sp.detail : this.note ? this.note : {
      prefix: "[ copy mode    ctrl-a send ctrl-a    esc cancel",
      cursor: "hjkl  w b word  u d page  a e line  g G ends  y3j y3k lines  ^y^e line  ^b^f page  v select  q quit",
      select: "hjkl move  w b word  u d page  a e line  y copy  v undo  q quit",
      copied: "",
    }[this.st];
    const p = this.preview();
    return v_flex()
      .id("copymode")
      .track_focus(this.handle)
      .on_key_down((e, cx) => { try { this.key(e, cx); } catch (err) { log("copymode: key threw " + err + " " + (err && err.stack)); } cx.stop_propagation(); })
      .size_full()
      .px(10)
      .py(5)
      .gap(3)
      .rounded(8)
      .bg(t.popover)
      .border_2()
      .border_color(accent)
      .text_size(12)
      .child(
        h_flex()
          .gap(10)
          .items_center()
          .child(div().px(8).py(2).rounded(4).bg(accent).text_color(ink).font_semibold().child(label))
          .child(div().text_color(sp ? t.foreground : t.muted).child(hint)),
      )
      .when(sp?.ok && sp.first, (el) =>
        el.child(div().truncate().text_color(t.foreground).child(`“${sp.first}”`)),
      )
      .when(p, (el) =>
        el.child(
          h_flex()
            .gap(8)
            .items_center()
            .truncate()
            .child(div().text_color(t.dim).child(`line ${p.row}`))
            .child(div().text_color(t.foreground).child(p.before))
            .child(div().bg(t.solid).text_color(t.solid_foreground).font_semibold().child(p.ch))
            .child(div().text_color(t.foreground).child(p.after)),
        ),
      );
  }
}
