import {
  createEffect,
  createMemo,
  For,
  on,
  onCleanup,
  onMount,
  Show,
  type Accessor,
} from "solid-js";
import { createGlow } from "./glow.ts";
import { I } from "../ui/Icon.tsx";
import { Tempo } from "../editor/Mix.tsx";
import { Modal } from "../dialogs/Modal.tsx";
import { colors } from "../art/palette.ts";
import { codeFor, keysOf, offsetOf, touch, whites } from "./piano.ts";
import { drumLane, hasMusic, noteName, pitchScale, steps } from "../score/score.ts";
import { sounds } from "./sounds.ts";
import type { Studio } from "../studio/studio.ts";
import "./keyboard.css";

const capNames: Record<string, string> = { Semicolon: ";", Quote: "'" };
const capOf = (code?: string) => code && (capNames[code] ?? code.slice(3));

export function Keyboard(props: { studio: Studio }) {
  const { instrument } = props.studio;
  return (
    <Modal
      name={instrument.shown() ? "Keyboard" : ""}
      class="overlay keyboard"
      close={instrument.close}
    >
      {() => <Panel studio={props.studio} />}
    </Modal>
  );
}

function Panel(props: { studio: Studio }) {
  const { instrument } = props.studio;
  return (
    <section
      class="panel"
      tabindex="-1"
      autofocus
      classList={{ capturing: instrument.recording() }}
      style={{ "--track": colors[instrument.lane()] }}
      // Keep focus off tapped buttons, so the next key always plays.
      onmousedown={(e) => {
        if (e.target.closest("button")) e.preventDefault();
      }}
    >
      <div class="controls">
        <Sounds studio={props.studio} />
        <Midi studio={props.studio} />
        <Octave studio={props.studio} />
        <button aria-label="Close" onclick={instrument.close}>
          <I n="close" />
        </button>
      </div>
      <Keys studio={props.studio} />
      <Recording studio={props.studio} />
    </section>
  );
}

function Sounds(props: { studio: Studio }) {
  const { instrument } = props.studio;
  return (
    <div class="sounds" role="group" aria-label="Sound">
      <For each={sounds}>
        {(sound) => (
          <button
            class="target"
            style={{ "--track": colors[sound.lane] }}
            aria-pressed={instrument.sound() === sound}
            disabled={instrument.recording()}
            onclick={() => instrument.choose(sound)}
          >
            {sound.name}
          </button>
        )}
      </For>
    </div>
  );
}

function Octave(props: { studio: Studio }) {
  const { instrument } = props.studio;
  return (
    <div
      class="octave"
      classList={{ away: instrument.lane() === drumLane }}
      role="group"
      aria-label="Octave"
    >
      <button
        title="Octave down (Z)"
        disabled={!instrument.canShift(-1)}
        onclick={() => instrument.shift(-1)}
      >
        −
      </button>
      <span>{noteName(0, instrument.base())}</span>
      <button
        title="Octave up (X)"
        disabled={!instrument.canShift(1)}
        onclick={() => instrument.shift(1)}
      >
        +
      </button>
    </div>
  );
}

function Midi(props: { studio: Studio }) {
  const { state, connect } = props.studio.instrument.midi;
  const label = () => {
    const now = state();
    if (now.status === "on") return now.devices[0] ?? "No MIDI keyboard";
    return now.status === "blocked" ? "MIDI blocked" : "Connect MIDI";
  };
  const connected = () => {
    const now = state();
    return now.status === "on" && now.devices.length > 0;
  };
  return (
    <Show when={state().status !== "unsupported"}>
      <button
        class="midi"
        classList={{ connected: connected() }}
        title={label()}
        disabled={state().status !== "idle"}
        onclick={() => void connect()}
      >
        <span>{label()}</span>
      </button>
    </Show>
  );
}

function Keys(props: { studio: Studio }) {
  const { instrument, p, playing, playhead } = props.studio;
  const { lane, base, octaves } = instrument;
  const keys = createMemo(() => keysOf(lane()));
  const total = () => (lane() === drumLane ? keys().length : whites);
  const span = () => (lane() === drumLane ? total() : 7 * octaves() + 1);
  const offset = () => (lane() === drumLane ? 0 : offsetOf(base()));
  const elements = new Map<number, HTMLElement>();
  let canvas!: HTMLCanvasElement, bed!: HTMLDivElement, strip!: HTMLDivElement;

  onMount(() => {
    const glow = createGlow(canvas, {
      keys,
      span,
      offset,
      playing,
      playhead,
      color: () => colors[lane()],
      part: () => p().tracks[lane()],
      slide(at) {
        strip.style.transform = `translate3d(${(-100 * at) / total()}%,0,0)`;
      },
      lit(pitch, on, echo) {
        elements.get(pitch)?.classList.toggle(echo ? "echo" : "down", on);
      },
    });
    instrument.connectLight(glow.light);
    createEffect(on(lane, glow.clear, { defer: true }));
    createEffect(on([offset, span, playing], glow.wake));
    const observer = new ResizeObserver(() =>
      instrument.setOctaves(bed.clientWidth < 640 ? 1 : 2),
    );
    observer.observe(bed);
    onCleanup(() => {
      glow.dispose();
      observer.disconnect();
    });
  });

  // Slide a finger across the keys to run up and down them.
  const strike = (e: PointerEvent) => {
    const box = bed.getBoundingClientRect();
    const hit = touch(
      keys(),
      offset() + ((e.clientX - box.left) / box.width) * span(),
      (e.clientY - box.top) / box.height,
    );
    const source = "pointer " + e.pointerId;
    if (!hit) return fingers.delete(source) && lift(e);
    if (fingers.get(source) === hit.pitch) return;
    fingers.set(source, hit.pitch);
    instrument.press(source, hit.pitch, hit.velocity, e.timeStamp);
  };
  const fingers = new Map<string, number>();
  const lift = (e: PointerEvent) => {
    const source = "pointer " + e.pointerId;
    fingers.delete(source);
    instrument.release(source, e.timeStamp);
  };

  return (
    <>
      <div class="light">
        <canvas ref={canvas} aria-hidden="true" />
        <p classList={{ away: instrument.touched() || playing() }}>
          <span class="typed">
            Play with A to {lane() === drumLane ? "J" : "’"}
            {lane() === drumLane ? "" : ". Z and X change octave"}
          </span>
          <span class="tapped">Tap or slide across the keys</span>
        </p>
      </div>
      <div
        ref={bed}
        class="bed"
        classList={{ pads: lane() === drumLane }}
        role="application"
        aria-label={instrument.sound().name + " keyboard"}
        onpointerdown={(e) => {
          if (e.button) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          strike(e);
        }}
        onpointermove={(e) => {
          if (fingers.has("pointer " + e.pointerId)) strike(e);
        }}
        onpointerup={lift}
        onpointercancel={lift}
        onlostpointercapture={lift}
      >
        <div
          ref={strip}
          class="strip"
          style={{ width: (100 * total()) / span() + "%" }}
        >
          <For each={keys()}>
            {(key) => (
              <span
                ref={(el) => {
                  elements.set(key.pitch, el);
                  onCleanup(() => elements.delete(key.pitch));
                }}
                class="key"
                classList={{ sharp: key.sharp }}
                style={{
                  left: (100 * key.x) / total() + "%",
                  width: (100 * key.width) / total() + "%",
                }}
              >
                <kbd>{capOf(codeFor(key.pitch, lane(), base()))}</kbd>
                <Show when={lane() === drumLane || key.pitch % 12 === 0}>
                  <small>{noteName(lane(), key.pitch)}</small>
                </Show>
              </span>
            )}
          </For>
        </div>
      </div>
    </>
  );
}

function Recording(props: { studio: Studio }) {
  const { instrument, p, playing, undo } = props.studio;
  return (
    <div class="take">
      <button
        class="record"
        title={instrument.recording() ? "Finish (R)" : "Record (R)"}
        aria-pressed={instrument.recording()}
        onclick={instrument.record}
      >
        <i /> <span>{instrument.recording() ? "Finish" : "Record"}</span>
      </button>
      <button
        title={playing() ? "Pause" : "Play"}
        disabled={!playing() && !hasMusic(p())}
        onclick={instrument.playPause}
      >
        <I n={playing() ? "pause" : "play"} />
      </button>
      <button
        title="Undo"
        disabled={instrument.recording() || !undo().length}
        onclick={() => props.studio.travel(true)}
      >
        <I n="undo" />
      </button>
      <Loop studio={props.studio} />
      <Tempo studio={props.studio} disabled={instrument.recording()} />
      <Toggle on={instrument.click()} change={instrument.chooseClick}>
        Click
      </Toggle>
      <Toggle on={instrument.snap()} change={instrument.setSnap}>
        Snap
      </Toggle>
    </div>
  );
}

function Toggle(props: {
  on: boolean;
  change: (on: boolean) => void;
  children: string;
}) {
  return (
    <button
      class="toggle"
      aria-pressed={props.on}
      onclick={() => props.change(!props.on)}
    >
      {props.children}
    </button>
  );
}

// The track being played, small enough to watch from the keys.
function Loop(props: { studio: Studio }) {
  const { instrument, p, playing, playhead } = props.studio;
  const notes = () => p().tracks[instrument.lane()];
  const scale: Accessor<(pitch: number) => number> = createMemo(() =>
    pitchScale(instrument.lane(), notes()),
  );
  const percent = (step: number) => (100 * step) / steps(p()) + "%";
  let head!: HTMLDivElement;
  createEffect(() => {
    if (!playing()) return;
    let frame = requestAnimationFrame(function move() {
      head.style.transform = `translateX(${percent(playhead())})`;
      frame = requestAnimationFrame(move);
    });
    onCleanup(() => cancelAnimationFrame(frame));
  });
  return (
    <div
      class="loop"
      classList={{ playing: playing() }}
      style={{ "--bar": 100 / p().bars + "%" }}
      aria-hidden="true"
    >
      <For each={notes()}>
        {([at, pitch, length, velocity = 1]) => (
          <i
            style={{
              left: percent(at),
              width: percent(Math.min(length, steps(p()) - at)),
              top: scale()(pitch) + "%",
              opacity: 0.42 + 0.58 * velocity,
            }}
          />
        )}
      </For>
      <div ref={head} class="now" />
    </div>
  );
}
