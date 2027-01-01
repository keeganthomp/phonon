import { createMemo, For, Show } from "solid-js";
import { chordNames } from "../band/harmony.ts";
import { colors } from "../art/palette.ts";
import { Mute, TrackName } from "../editor/Mix.tsx";
import { longestGap } from "../band/band.ts";
import { effectIds, processors, type Rack } from "../score/effects.ts";
import {
  barSteps,
  clamp,
  drumLane,
  names,
  noteName,
  pitchScale,
  steps,
} from "../score/score.ts";
import { noteStyle } from "../ui/note.ts";
import type { Studio } from "./studio.ts";

// The whole loop at a glance: a track to a row, with its name and fader.
export function Roll(props: { studio: Studio }) {
  const { player, refs, score, stage } = props.studio;
  const { jump, position } = player;
  const { editorLane } = stage;
  const length = createMemo(() => steps(score()));
  const columns = createMemo(() => (score().bars === 1 ? 4 : score().bars));
  // A chord is named once it can be heard.
  const chords = createMemo(() =>
    props.studio.band.waiting().length ? [] : chordNames(score()),
  );
  const stepAt = (e: MouseEvent, el: Element) => {
    const box = el.getBoundingClientRect();
    const step = (length() * (e.clientX - box.left)) / box.width;
    return clamp(Math.floor(step), 0, length() - 1);
  };
  return (
    <div class="roll">
      <div class="labels">
        <For each={names}>
          {(_, i) => <Label studio={props.studio} lane={i()} />}
        </For>
      </div>
      <div
        class="music"
        style={{ "--column": 100 / columns() + "%" }}
        ref={(el) => (refs.music = el)}
      >
        <div
          class="ruler"
          classList={{ named: chords().length > 0, long: columns() > 4 }}
          onpointerdown={(e) => {
            if (e.button) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            jump(stepAt(e, e.currentTarget));
          }}
          onpointermove={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
            const step = stepAt(e, e.currentTarget);
            if (step !== Math.floor(position())) jump(step);
          }}
        >
          {Array.from({ length: columns() }, (_, i) => (
            <span>{i + 1}</span>
          ))}
          <For each={chords()}>
            {({ at, name }) => (
              <b
                classList={{ inner: at % barSteps > 0 }}
                style={{ left: (100 * at) / length() + "%" }}
              >
                {name}
              </b>
            )}
          </For>
        </div>
        <For each={names}>
          {(_, i) => (
            <Lane
              studio={props.studio}
              lane={i()}
              length={length()}
              edit={(e) => stage.edit(i(), stepAt(e, e.currentTarget))}
            />
          )}
        </For>
        <Invite studio={props.studio} />
        <Show when={editorLane() !== undefined}>
          <div
            class="window"
            style={{
              "--track": colors[editorLane()!],
              transform: `translateY(${editorLane()! * 100}%)`,
            }}
          >
            <i ref={(el) => (refs.window = el)} />
          </div>
        </Show>
        <div class="head" ref={(el) => (refs.head = el)} />
      </div>
    </div>
  );
}

// Stands in the empty tracks it offers to fill. It keeps its place and its
// players while it leaves.
function Invite(props: { studio: Studio }) {
  const { band, capture, locked, score } = props.studio;
  const room = createMemo<number[]>(
    (last) => (band.offered() ? longestGap(score()) : last),
    [],
  );
  const shown = () => band.offered() && !capture.active() && !locked();
  return (
    <div
      class="invite"
      classList={{ away: !shown() }}
      style={{ "--first": room()[0], "--rows": room().length }}
    >
      <button disabled={!shown()} onclick={band.invite}>
        <span aria-hidden="true">
          <For each={room()}>
            {(lane) => <i style={{ background: colors[lane] }} />}
          </For>
        </span>
        Bring in the band
      </button>
    </div>
  );
}

const describeEffects = (rack: Rack) =>
  effectIds
    .filter((id) => rack[id])
    .map((id) => `${processors[id].label} ${Math.round(rack[id]! * 100)}%`)
    .join(" · ");

function Label(props: { studio: Studio; lane: number }) {
  const { display, score, stage } = props.studio;
  const effects = createMemo(() =>
    describeEffects(score().effects[props.lane]),
  );
  return (
    <div
      class="label"
      style={{ "--track": colors[props.lane] }}
      classList={{
        muted: !score().levels[props.lane],
        vacant:
          !score().tracks[props.lane].length ||
          props.studio.band.waiting().includes(props.lane),
        open: stage.editing() === props.lane,
      }}
    >
      <Mute studio={props.studio} lane={props.lane} />
      <TrackName
        studio={props.studio}
        lane={props.lane}
        effects={effects()}
        meter={(el) => (display.meters[props.lane] = el)}
      />
    </div>
  );
}

function Lane(props: {
  studio: Studio;
  lane: number;
  length: number;
  edit: (e: MouseEvent & { currentTarget: Element }) => void;
}) {
  const { display, score } = props.studio;
  const notes = createMemo(() => score().tracks[props.lane]);
  const scale = createMemo(() => pitchScale(props.lane, notes()));
  // Leave a sliver between notes that touch.
  const width = () => (props.lane === drumLane ? 0.5 : 0.93);
  return (
    <div
      ref={(el) => (display.lanes[props.lane] = el)}
      style={{ "--track": colors[props.lane] }}
      class="lane"
      classList={{
        muted: !score().levels[props.lane],
        waiting: props.studio.band.waiting().includes(props.lane),
      }}
      onclick={(e) => props.edit(e)}
    >
      <For each={notes()}>
        {(note) => (
          <i
            title={noteName(props.lane, note[1])}
            style={noteStyle(note, props.length, scale(), width())}
          />
        )}
      </For>
    </div>
  );
}
