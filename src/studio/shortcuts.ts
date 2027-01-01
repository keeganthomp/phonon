import { onCleanup, onMount } from "solid-js";
import type { Studio } from "./studio.ts";

// Every key that works outside a text field. The keyboard takes them all while
// it is open, and the note editor gets the first look after that.
export function installShortcuts(studio: Studio) {
  const { capture, instrument, popup, open, close, locked, stage } = studio;
  const { pendingEdit, refs } = studio;

  function escape() {
    if (popup()) close();
    else if (pendingEdit()) pendingEdit()!.abort();
    else if (capture.listening() || capture.working()) capture.cancel();
    else stage.close();
  }

  function keydown(e: KeyboardEvent) {
    if (instrument.shown()) return instrument.keydown(e);
    const command = e.metaKey || e.ctrlKey;
    const target = e.target as HTMLElement;
    const typing = target.tagName === "INPUT";
    const recording = !!capture.mode();
    // Shift capitalizes the letter on most systems.
    const letter = e.key.toLowerCase();

    if (command && letter === "k") {
      if (recording || locked() || (popup() && popup() !== "Model")) return;
      e.preventDefault();
      return open(popup() ? "" : "Model");
    }
    if (!popup() && !typing && stage.key(e)) return e.preventDefault();
    if (e.key === "Escape") return escape();
    if (typing || popup()) return;
    if (e.code === "Space") {
      // Space presses a focused button.
      if (target.matches("button:focus-visible")) return;
      e.preventDefault();
      if (e.repeat) return;
      if (recording) capture.finish();
      else void studio.toggle();
    } else if (command && letter === "z") {
      e.preventDefault();
      studio.travel(!e.shiftKey);
    } else if (e.key === "k" && !command && !recording) {
      e.preventDefault();
      instrument.open();
    } else if (e.key === "b" && !command) {
      e.preventDefault();
      void studio.band.invite();
    } else if (e.key === "/" && !recording) {
      e.preventDefault();
      refs.input.focus();
    }
  }
  onMount(() => window.addEventListener("keydown", keydown));
  onCleanup(() => window.removeEventListener("keydown", keydown));
}
