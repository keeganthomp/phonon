import { createMemo } from "solid-js";
import { Dialogs } from "../dialogs/Dialogs.tsx";
import { Keyboard } from "../keyboard/Keyboard.tsx";
import { glide } from "../ui/motion.ts";
import { Header } from "./Header.tsx";
import { Prompt } from "./Prompt.tsx";
import { Roll } from "./Roll.tsx";
import { Routing } from "./Routing.tsx";
import { installShortcuts } from "./shortcuts.ts";
import { Stage } from "./Stage.tsx";
import { createStudio } from "./studio.ts";
import { Transport } from "./Transport.tsx";

export function App() {
  const studio = createStudio();
  installShortcuts(studio);
  const { capture, empty, refs } = studio;
  const { active, listening, working } = capture;
  const editing = () => studio.stage.editing() !== undefined;
  const welcoming = createMemo(
    () => empty() && !listening() && !working() && !capture.review(),
  );
  // Everything that moves the stage and controls.
  const layout = createMemo(() => {
    if (editing()) return "editing";
    if (welcoming()) return "welcome";
    return empty() ? "empty" : "loop";
  });
  glide(layout, () => [refs.art, ...Array.from(refs.desk.children)]);
  return (
    <main
      classList={{
        recording: !!capture.mode(),
        running: studio.playing(),
        empty: empty(),
        welcoming: welcoming(),
        voicing: active() || working(),
        editing: editing(),
      }}
    >
      <Header studio={studio} />
      <Stage studio={studio} />
      <section class="desk" ref={(el) => (refs.desk = el)}>
        <div class="welcome">
          <h1>
            <span>Hum,</span> <span>sing</span> <span>or</span>{" "}
            <span>beatbox</span>
          </h1>
          <p>Tap Talk, hum a few notes, then bring in the band.</p>
        </div>
        <Transport studio={studio} />
        <Roll studio={studio} />
        <Routing studio={studio} />
        <Prompt studio={studio} />
      </section>
      <input
        hidden
        type="file"
        ref={(el) => (refs.file = el)}
        onchange={studio.load}
      />
      <Dialogs studio={studio} />
      <Keyboard studio={studio} />
    </main>
  );
}
