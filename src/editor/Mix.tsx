import { createSignal, Show } from "solid-js";
import { I } from "../ui/Icon.tsx";
import { trackName, maxLevel } from "../score/score.ts";
import type { Studio } from "../studio/studio.ts";

const percent = (level: number) => Math.round(level * 100) + "%";

// Drag to change a value, or let go in place to tap. One gesture owns the
// pointer from the start, so a scrub never turns into a click.
function scrub(
  studio: Studio,
  options: {
    read: () => number;
    write: (value: number) => void;
    scale: number;
    tap: () => void;
    active: (on: boolean) => void;
  },
) {
  let from: { id: number; x: number; y: number; value: number } | undefined,
    moving = false;
  const end = (keep: boolean) => {
    if (!from) return;
    from = undefined;
    if (moving) {
      if (keep) studio.gestures.commit();
      else studio.gestures.revert();
      options.active(false);
    }
  };
  return {
    onpointerdown(e: PointerEvent & { currentTarget: HTMLElement }) {
      moving = false;
      if (e.button || studio.sessionLocked()) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      from = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        value: options.read(),
      };
    },
    onpointermove(e: PointerEvent) {
      if (from?.id !== e.pointerId) return;
      const by = e.clientX - from.x - (e.clientY - from.y);
      if (!moving) {
        if (Math.abs(by) < 6) return;
        moving = true;
        options.active(true);
        // Start from here, without a jump past the threshold.
        from.x = e.clientX;
        from.y = e.clientY;
        return;
      }
      options.write(from.value + by * options.scale);
    },
    onpointerup: () => end(true),
    onpointercancel: () => end(false),
    onlostpointercapture: () => end(false),
    onclick(e: MouseEvent) {
      if (moving) {
        moving = false;
        e.preventDefault();
        return;
      }
      options.tap();
    },
  };
}

export function Mute(props: { studio: Studio; lane: number }) {
  const { score, gestures, sessionLocked } = props.studio;
  const silent = () => !score().levels[props.lane];
  return (
    <button
      class="mute"
      title={silent() ? "Unmute" : "Mute"}
      aria-label={"Mute " + trackName(score(), props.lane)}
      aria-pressed={silent()}
      disabled={sessionLocked()}
      onclick={() => gestures.mute(props.lane)}
    >
      <I n={silent() ? "muted" : "sound"} />
    </button>
  );
}

export function TrackName(props: {
  studio: Studio;
  lane: number;
  effects: string;
  meter: (el: HTMLElement) => void;
}) {
  const { score, stage, gestures, sessionLocked } = props.studio;
  const [active, activate] = createSignal(false);
  const level = () => score().levels[props.lane];
  const events = scrub(props.studio, {
    read: level,
    write: (value) => gestures.fade(props.lane, value),
    scale: 0.008,
    active: activate,
    tap: () =>
      stage.editing() === props.lane ? stage.close() : stage.edit(props.lane),
  });
  return (
    <button
      class="name"
      classList={{ scrubbing: active() }}
      title="Tap to edit notes. Drag for volume."
      aria-label={"Edit " + trackName(score(), props.lane)}
      aria-expanded={stage.editing() === props.lane}
      disabled={sessionLocked()}
      {...events}
    >
      <span>
        {active() ? percent(level()) : trackName(score(), props.lane)}
      </span>
      <Show when={props.effects}>
        <small title={props.effects}>FX</small>
      </Show>
      <i class="fader" style={{ transform: `scaleX(${level() / maxLevel})` }}>
        <i ref={props.meter} />
      </i>
    </button>
  );
}

export function Volume(props: { studio: Studio; lane: number }) {
  const { score, gestures, sessionLocked } = props.studio;
  const level = () => score().levels[props.lane];
  return (
    <label class="volume">
      <input
        type="range"
        min="0"
        max={maxLevel}
        step="0.01"
        aria-label={trackName(score(), props.lane) + " volume"}
        aria-valuetext={percent(level())}
        disabled={sessionLocked()}
        value={level()}
        style={{ "--fill": (100 * level()) / maxLevel + "%" }}
        onInput={(e) =>
          gestures.fade(props.lane, e.currentTarget.valueAsNumber)
        }
        onchange={() => gestures.commit()}
      />
      <span>{percent(level())}</span>
    </label>
  );
}

export function Tempo(props: { studio: Studio; disabled?: boolean }) {
  const { score, gestures, sessionLocked } = props.studio;
  const [active, activate] = createSignal(false);
  const [typing, type] = createSignal(false);
  const events = scrub(props.studio, {
    read: () => score().bpm,
    write: gestures.tempo,
    scale: 0.35,
    active: activate,
    tap: () => type(true),
  });
  function finish(text: string) {
    if (!typing()) return;
    type(false);
    const bpm = parseFloat(text);
    if (!Number.isFinite(bpm) || Math.round(bpm) === score().bpm) return;
    gestures.tempo(bpm);
    gestures.commit();
  }
  return (
    <Show
      when={typing()}
      fallback={
        <button
          class="bpm"
          classList={{ scrubbing: active() }}
          title="Drag to change tempo. Tap to type."
          aria-label={`Tempo, ${score().bpm} BPM`}
          disabled={props.disabled || sessionLocked()}
          {...events}
          onkeydown={(e) => {
            const by = +(e.key === "ArrowUp") - +(e.key === "ArrowDown");
            if (!by) return;
            e.preventDefault();
            e.stopPropagation();
            gestures.tempo(score().bpm + by * (e.shiftKey ? 10 : 1));
            gestures.commit({ nudge: true });
          }}
        >
          <strong>{score().bpm}</strong> BPM
        </button>
      }
    >
      <span class="bpm">
        <input
          ref={(el) => queueMicrotask(() => (el.focus(), el.select()))}
          aria-label="Tempo in BPM"
          inputmode="numeric"
          maxlength="3"
          value={score().bpm}
          onblur={(e) => finish(e.currentTarget.value)}
          onkeydown={(e) => {
            if (e.key === "Enter") finish(e.currentTarget.value);
            if (e.key === "Escape") {
              e.stopPropagation();
              type(false);
            }
          }}
        />{" "}
        BPM
      </span>
    </Show>
  );
}
