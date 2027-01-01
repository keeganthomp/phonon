import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
} from "solid-js";
import glint from "../../examples/glint.json" with { type: "json" };
import { colors } from "../art/palette.ts";
import { micLevel } from "../audio/audio.ts";
import { auditionEdit, partChanged, reuseLanes } from "../audio/schedule.ts";
import { createGestures } from "../editor/gesture.ts";
import { createStage, type StageRefs } from "../editor/stage.ts";
import { createInstrument } from "../keyboard/instrument.ts";
import { modelName } from "../model/catalog.ts";
import { createModels } from "../model/connections.ts";
import type { OnSound } from "../model/latency.ts";
import {
  agent,
  ConnectionExpired,
  device,
  onDevice,
  receivesAudio,
  retryModel,
  type Provider,
} from "../model/models.ts";
import type { Take, Target } from "../model/take.ts";
import { finishes } from "../score/finish.ts";
import { applyPatch } from "../score/patch.ts";
import {
  activeLanes,
  emptyScore,
  hasMusic,
  names,
  readScore,
  steps,
  trackName,
  type Score,
} from "../score/score.ts";
import { count, reason } from "../ui/text.ts";
import { createBand } from "./band.ts";
import { createCapture } from "./capture.ts";
import { createDisplay, type DisplayRefs } from "./display.ts";
import { createHistory, type Snapshot } from "./history.ts";
import { createImporter } from "./importer.ts";
import { createPlayer } from "./player.ts";
import { createAutosave, readSaved } from "./project.ts";
import type { Idea } from "./suggestions.ts";

type AudioIntent = "Talk" | "Capture" | "Check model" | "Review take";
export type DialogName =
  | AudioIntent
  | "Compare models"
  | "Export"
  | "Model"
  | "Project"
  | "Quick start"
  | "Tools";
type Refs = StageRefs &
  DisplayRefs & {
    desk: HTMLElement;
    picker: HTMLButtonElement;
    input: HTMLInputElement;
    file: HTMLInputElement;
  };
type Action = "edit" | "history" | "load" | "audition";

const toastTime = 3700;

function laneChanged(before: Score, after: Score, lane: number) {
  return (
    partChanged(before, after, lane) ||
    before.effects[lane] !== after.effects[lane] ||
    before.levels[lane] !== after.levels[lane]
  );
}

// Name what an edit changed: "Keys + Bass · 120 BPM · 4 bars".
function describeEdit(before: Score, after: Score) {
  const changed = names.flatMap((_, i) =>
    laneChanged(before, after, i) ? [trackName(after, i)] : [],
  );
  return [
    changed.length > 2 ? changed.length + " tracks" : changed.join(" + "),
    before.finish !== after.finish ? finishes[after.finish].name : "",
    before.bpm !== after.bpm ? after.bpm + " BPM" : "",
    before.bars !== after.bars ? count(after.bars, "bar") : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function createStudio() {
  const saved = readSaved();
  const [score, setScore] = createSignal<Score>(saved?.score ?? emptyScore());
  const [title, rename] = createSignal(saved?.name || "Untitled");
  const [prompt, write] = createSignal("");
  // What the studio is busy with, in words. Empty when idle.
  const [busy, wait] = createSignal("");
  const [pendingEdit, setPendingEdit] = createSignal<AbortController>();
  const [example, setExample] = createSignal<Score>();
  const refs = {} as Refs;
  const history = createHistory();
  const { undo, redo } = history;
  const player = createPlayer(score);
  const { playing, position, prepare, jump } = player;
  const display = createDisplay();

  const [toast, say] = createSignal("");
  const [accent, setAccent] = createSignal("");
  let toastTimer = 0;
  function message(text: string, tint = "") {
    setAccent(tint);
    say(text);
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => say(""), toastTime);
  }
  function error(e: unknown, fallback?: string) {
    // An expired connection only fails again. Keep the take on this device.
    if (e instanceof ConnectionExpired)
      batch(() => {
        capture.retarget(device);
        models.disconnect(e.vendor);
      });
    message(reason(e, fallback));
  }

  const [popup, setPopup] = createSignal<DialogName | "">("");
  const [toolLane, setToolLane] = createSignal<number>();
  // A prompt waiting for a model, and what an audio model is wanted for.
  const [pendingPrompt, setPendingPrompt] = createSignal("");
  const [audioIntent, setAudioIntent] = createSignal<AudioIntent>();
  function open(dialog: DialogName | "", prompt = "", lane?: number) {
    setToolLane(lane);
    setPendingPrompt(prompt);
    setAudioIntent(undefined);
    setPopup(dialog);
  }
  const close = () => open("");

  const models = createModels();
  const provider = models.active;
  // Who hears a take: the chosen model if it can, otherwise this device.
  const listener = () => {
    const chosen = provider();
    return chosen && receivesAudio(chosen) ? chosen : device;
  };
  function requestAudio(intent: AudioIntent, choose = false) {
    if (sessionLocked()) return;
    const check = intent === "Check model";
    if (!choose && (!check || provider())) return open(intent);
    if (!check && !import.meta.env.DEV && import.meta.env.VITE_CLOUD !== "1")
      return message("Use the hosted studio or dev server for audio models.");
    setAudioIntent(intent);
    setPopup("Model");
  }
  function selectModel(chosen: Provider) {
    const waiting = pendingPrompt();
    const intent =
      audioIntent() ??
      (!waiting && capture.review()?.failure && receivesAudio(chosen)
        ? "Review take"
        : undefined);
    if (intent && intent !== "Check model" && !receivesAudio(chosen)) return;
    batch(() => {
      // A take heard on this device stays open to a second opinion.
      if (intent === "Review take" || onDevice(listener()))
        capture.retarget(chosen);
      models.choose(chosen);
      open(intent ?? "");
    });
    if (waiting) void send(waiting, waiting !== prompt());
    else if (!intent && prompt()) refs.input.focus();
  }

  const snapshot = (project: boolean): Snapshot => ({
    score: score(),
    project: project ? { name: title(), draft: prompt() } : undefined,
  });
  const inExample = () =>
    score() === example() &&
    title() === glint.name &&
    undo().at(-1)?.project !== undefined;
  const { save, flush } = createAutosave(
    () => {
      // Previewing the example leaves the original project on disk until an edit.
      const original = inExample() ? undo().at(-1) : undefined;
      return {
        score: original?.score ?? score(),
        name: original?.project?.name ?? title(),
        faders: gestures.faders,
      };
    },
    () => message("Local storage unavailable. Export a project to save."),
  );

  // Remember only an unambiguous part. Undo restores its previous context.
  const recent = new WeakMap<Score, number>();
  const focus = (score: Score) => recent.get(score);
  function follow(before: Score, after: Score, lead?: number) {
    const touched = activeLanes(after).filter((i) =>
      laneChanged(before, after, i),
    );
    const last =
      lead ??
      (touched.length === 1
        ? touched[0]
        : !touched.length
          ? focus(before)
          : undefined);
    if (last !== undefined && after.tracks[last].length)
      recent.set(after, last);
  }

  const apply = (
    next: Score,
    action: Action = "edit",
    lead?: number,
    onSound?: OnSound,
  ) =>
    batch(() => {
      gestures.commit();
      const before = score();
      // History already holds immutable scores with their exact lane identities
      // and follow-up focus. Rebuilding them would break both associations.
      if (action !== "history") next = reuseLanes(before, next);
      if (action === "edit" && before === next)
        throw Error("No change. Try describing the sound another way.");
      if (action !== "history" && before !== next) {
        if (action !== "load") follow(before, next, lead);
        history.record(snapshot(action === "load"));
      }
      if (before.bpm !== next.bpm || before.bars !== next.bars)
        player.breakRun();
      setScore(next);
      const silent = !hasMusic(next);
      if (silent) player.pause();
      if (action === "audition") player.start();
      if (
        silent ||
        action === "load" ||
        action === "audition" ||
        position() >= steps(next)
      )
        jump(0, onSound);
      else player.sync();
      save();
      const at = performance.now();
      next.tracks.forEach((notes, i) => {
        // A part waiting for its bar lights up when it comes in.
        if (band.waiting().includes(i)) return;
        if (laneChanged(before, next, i) || before.bpm !== next.bpm)
          display.touch(i, at, notes.length > 0, !before.tracks[i].length);
      });
    });
  // A spoken undo belongs to the previous phrase even if the next one is
  // already recording. Only direct UI actions need to wait for capture.
  function moveHistory(back: boolean) {
    const target = (back ? undo() : redo()).at(-1);
    if (!target) return;
    message(back ? "Undone" : "Redone");
    const { score, project } = target;
    batch(() => {
      history.move(back, snapshot(!!project));
      if (project) {
        rename(project.name);
        write(project.draft);
      }
      apply(score, "history");
    });
  }
  function travel(back: boolean) {
    if (gestures.active() || locked() || capture.active()) return;
    moveHistory(back);
  }

  const gestures = createGestures(
    {
      score,
      locked: () => sessionLocked(),
      show(next) {
        // A new tempo or an undone one breaks the current pass of the loop.
        if (score().bpm !== next.bpm) player.breakRun();
        setScore(next);
        player.sync();
      },
      record(base, next, lane = focus(base), extend) {
        batch(() => {
          setScore(next);
          if (lane !== undefined && next.tracks[lane].length)
            recent.set(next, lane);
          if (extend) history.extend();
          else history.record({ score: base });
          if (!hasMusic(next) && playing()) player.stop();
          else player.sync();
          save();
        });
      },
    },
    saved?.faders,
  );

  async function toggle() {
    if (capture.manual() || capture.opening() || !hasMusic(score())) return;
    try {
      await player.toggle();
    } catch (e) {
      error(e);
    }
  }
  // Playback commands, spoken or typed.
  async function transport(command: string) {
    if (command === "undo" || command === "redo")
      return moveHistory(command === "undo");
    if (command === "rewind") {
      jump();
      return message("Rewound");
    }
    const shouldPlay = command === "play";
    if (shouldPlay && !hasMusic(score()))
      return message("Hum, beatbox or describe a part first.");
    if (playing() !== shouldPlay) await toggle();
    if (command === "stop") jump();
    message(shouldPlay ? "Playing" : command === "stop" ? "Stopped" : "Paused");
  }

  // The sound of the whole loop. A take stays open to a second reading.
  function finish(index: number) {
    if (sessionLocked() || index === score().finish) return;
    capture.edit(() => gestures.finish(index));
    const { name, detail } = finishes[index];
    message(`${name} · ${detail}`);
  }

  // A suggestion this device can carry out itself needs no model.
  async function tryIdea({ text, edit }: Idea) {
    if (provider() || !edit) return send(text, true);
    if (sessionLocked()) return;
    const before = score();
    const audio = prepare();
    try {
      const next = applyPatch(before, edit);
      const audible = auditionEdit(before, next, playing(), position());
      await audio;
      if (before !== score()) return;
      capture.edit(() => apply(next, audible ? "audition" : "edit"));
      message(describeEdit(before, score()));
    } catch (e) {
      error(e);
    }
  }

  // A preset keeps whatever is already in the prompt field.
  async function send(request = prompt(), preset = false) {
    if (!request.trim() || sessionLocked()) return;
    const chosen = provider();
    if (!chosen) {
      if (!preset || !prompt()) write(request);
      return open("Model", request);
    }
    close();
    if (!preset) write("");
    const before = score();
    const controller = new AbortController();
    const { signal } = controller;
    let expired = false;
    setPendingEdit(controller);
    try {
      wait(modelName(chosen.model) + " · Editing…");
      // Unlock Web Audio in the initiating gesture while the model works.
      const audio = prepare().then(
        () => true,
        () => false,
      );
      const next = await agent(before, request, chosen, {
        focus: focus(before),
        signal,
        onRetry: wait,
      });
      signal.throwIfAborted();
      if (before !== score() || chosen !== provider())
        throw Error("Project changed. Try again.");
      if ("transport" in next) {
        setPendingEdit(undefined);
        return await transport(next.transport);
      }
      const audition = auditionEdit(before, next, playing(), position());
      const ready = audition && (await audio);
      signal.throwIfAborted();
      capture.edit(() => apply(next, ready ? "audition" : "edit"));
      message(
        audition && !ready
          ? "Music ready. Tap Play to listen."
          : describeEdit(before, score()) || "Updated",
      );
    } catch (e) {
      if (!prompt() && (!preset || !signal.aborted)) write(request);
      if (signal.aborted) message("Edit canceled");
      else error(e);
      expired = e instanceof ConnectionExpired;
    } finally {
      setPendingEdit(undefined);
      wait("");
    }
    if (expired) open("Model", request);
  }

  const capture = createCapture({
    playhead: player.clock,
    prepare,
    score,
    focus,
    message,
    error,
    pause: player.stop,
    provider: listener,
    commit(next, lanes, model, part = next, onSound) {
      const audible =
        lanes.length > 0 || auditionEdit(score(), next, playing(), position());
      apply(next, audible ? "audition" : "edit", lanes[0], onSound);
      const summary = lanes.map((i) => trackName(next, i)).join(" with ");
      message(
        summary
          ? summary + " · " + count(part.bars, "bar")
          : modelName(model) + " · Updated",
        colors[lanes[0]],
      );
    },
    transport,
  });
  const locked = () =>
    !!busy() || capture.working() || capture.opening() || capture.manual();
  const sessionLocked = () => locked() || capture.automatic();

  const band = createBand({
    score,
    player,
    locked: () => locked() || capture.active() || gestures.active(),
    finish() {
      if (capture.automatic()) capture.finish();
      say("");
      stage.close();
    },
    apply: (next) => capture.edit(() => apply(next, "edit", focus(score()))),
    drop: display.drop,
    message,
    error,
  });

  // After a usage limit, the other model that could read the same recording.
  const retryChoice = () => {
    const clip = capture.review();
    return clip?.limited ? retryModel(clip.provider) : undefined;
  };
  function recover(correction?: string, target?: Target) {
    const clip = capture.review(),
      chosen = retryChoice();
    if (!clip || !chosen || sessionLocked()) return;
    batch(() => {
      close();
      capture.retarget(chosen);
      models.choose(chosen);
    });
    void capture.retry(
      correction ?? clip.correction ?? "",
      target ?? clip.attempt?.target ?? clip.take.target,
      clip.attempt?.shape,
    );
  }

  // Nothing leaves the browser until a model is connected, so the first tap
  // opens the mic. After that, say who listens before the next one does.
  function talk() {
    const chosen = listener();
    if (!("vendor" in chosen) || models.consented(chosen.vendor)) start("Talk");
    else requestAudio("Talk");
  }
  function start(mode: Take | "Talk") {
    if (sessionLocked()) return;
    const chosen = listener();
    if (mode === "Talk" && "vendor" in chosen) models.consent(chosen.vendor);
    close();
    say("");
    void capture.begin(mode);
  }

  const stage = createStage({
    score,
    locked: sessionLocked,
    message,
    refs,
    gestures,
    transport: {
      playing,
      position,
      playhead: player.playhead,
      prepare,
      seek(step) {
        if (playing() || step !== Math.floor(position())) jump(step);
      },
    },
  });
  // Deleting the last note keeps the editor, and the layout, where they are.
  const empty = createMemo(
    () => !hasMusic(score()) && stage.editing() === undefined,
  );
  // The voice needs the stage.
  createEffect(() => {
    if (capture.listening()) stage.close();
  });
  const instrument = createInstrument({
    score,
    locked: sessionLocked,
    message,
    gestures,
    undo: () => travel(true),
    focus: () => stage.editing() ?? focus(score()),
    transport: { ...player, toggle },
  });

  function loadSession(next: Score, name: string) {
    close();
    capture.discard();
    batch(() => {
      apply(next, "load");
      rename(name);
      write("");
    });
  }
  async function playExample() {
    if (
      sessionLocked() ||
      hasMusic(score()) ||
      capture.review() ||
      redo().length
    )
      return;
    wait("Opening…");
    try {
      await prepare();
      batch(() => {
        player.start();
        loadSession(readScore(glint.score), glint.name);
        setExample(score());
        message("Tap a track to edit its notes");
      });
    } catch (e) {
      error(e);
    } finally {
      wait("");
    }
  }
  const importer = createImporter({
    input: () => refs.file,
    listener,
    prepare,
    open: loadSession,
    closeDialog: close,
    interpret: capture.music,
    message,
    error,
    wait,
  });

  onMount(() => {
    window.addEventListener("pagehide", flush);
    const dispose = display.mount(refs, {
      score,
      playing,
      recording: capture.recording,
      busy: () => busy() || (capture.working() ? "Interpreting" : ""),
      resting: () => stage.editing() !== undefined || instrument.shown(),
      peaks: player.peaks,
      playhead: player.playhead,
      trace: capture.live,
      target: capture.target,
      waiting: band.waiting,
      micLevel() {
        if (capture.automatic()) return capture.queued() ? 0 : micLevel();
      },
    });
    onCleanup(() => {
      pendingEdit()?.abort();
      window.removeEventListener("pagehide", flush);
      flush();
      dispose();
      clearTimeout(toastTimer);
    });
  });

  return {
    score,
    empty,
    title,
    rename,
    save,
    focus,
    history,
    travel,
    player,
    toggle,
    finish,
    playing,
    playhead: player.playhead,
    prompt,
    write,
    send,
    tryIdea,
    busy,
    wait,
    pendingEdit,
    toast,
    accent,
    message,
    error,
    popup,
    open,
    close,
    toolLane,
    pendingPrompt,
    audioIntent,
    models,
    provider,
    listener,
    selectModel,
    requestAudio,
    locked,
    sessionLocked,
    capture,
    band,
    talk,
    start,
    retryChoice,
    recover,
    stage,
    gestures,
    instrument,
    loadSession,
    pick: importer.pick,
    load: importer.load,
    playExample,
    inExample,
    redoExample: () => !!example() && redo().at(-1)?.score === example(),
    display,
    refs,
  };
}
export type Studio = ReturnType<typeof createStudio>;
