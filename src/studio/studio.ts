import glint from "../../examples/glint.json" with { type: "json" };
import { modelName } from "../model/catalog.ts";
import { readMidi, maxMidiBytes } from "../score/midi.ts";
import {
  createModels,
  agent,
  receivesAudio,
  retryModel,
  type Provider,
} from "../model/models.ts";
import {
  batch,
  createEffect,
  createMemo,
  createSignal as sig,
  onCleanup,
  onMount,
} from "solid-js";
import {
  emptyScore,
  readScore,
  names,
  trackName,
  hasMusic,
  steps,
  toSteps,
  type Score,
} from "../score/score.ts";
import { init, update, micLevel, outputDelay } from "../audio/audio.ts";
import { createGestures } from "../editor/gesture.ts";
import { createInstrument } from "../keyboard/instrument.ts";
import { withClick } from "../keyboard/sounds.ts";
import { createStage, type StageRefs } from "../editor/stage.ts";
import type { OnSound } from "../model/latency.ts";
import { createCapture } from "./capture.ts";
import { destinations, type Take, type Target } from "../model/performance.ts";
import { reuseLanes, auditionEdit, partChanged } from "../audio/schedule.ts";
import { colors } from "../art/palette.ts";
import { sculpture } from "../art/art.ts";
import { createTrail } from "../art/trail.ts";
import { reducedMotion } from "../ui/motion.ts";

type Snapshot = { score: Score; project?: { name: string; draft: string } };
type AudioIntent = "Talk" | "Capture" | "Check model" | "Review take";

// Keep a voice recorded on either side of a stereo file.
function mono(buffer: AudioBuffer) {
  const count = buffer.numberOfChannels;
  if (count === 1) return buffer.getChannelData(0);
  const mix = new Float32Array(buffer.length);
  for (let c = 0; c < count; c++) {
    const channel = buffer.getChannelData(c);
    for (let i = 0; i < mix.length; i++) mix[i] += channel[i] / count;
  }
  return mix;
}

export function createStudio() {
  let saved: { score: Score; name: string; faders?: unknown } | null,
    sampled = 0,
    started = false;
  try {
    const parsed = JSON.parse(localStorage.phonon);
    saved = {
      score: readScore(parsed.score),
      name: String(parsed.name),
      faders: parsed.faders,
    };
  } catch {
    saved = null;
  }
  const [p, set] = sig<Score>(saved?.score || emptyScore()),
    [title, rename] = sig(saved?.name || "Untitled"),
    [playing, play] = sig(false),
    [pos, seek] = sig(0),
    [popup, setPopup] = sig(""),
    [toast, say] = sig(""),
    [q, write] = sig(""),
    [undo, U] = sig<Snapshot[]>([]),
    [redo, R] = sig<Snapshot[]>([]),
    [busy, wait] = sig(""),
    [pendingEdit, setPendingEdit] = sig<AbortController>(),
    [toolLane, setToolLane] = sig<number>(),
    [example, setExample] = sig<Score>(),
    [pendingPrompt, setPendingPrompt] = sig(""),
    [audioIntent, setAudioIntent] = sig<AudioIntent>(),
    [loop, setLoop] = sig(true);
  const refs = {} as StageRefs & {
    desk: HTMLElement;
    art: HTMLElement;
    bars?: HTMLDivElement;
    picker: HTMLButtonElement;
    input: HTMLInputElement;
    file: HTMLInputElement;
    music: HTMLDivElement;
    head: HTMLDivElement;
  };
  let timer: number;
  let run = 0;
  const models = createModels();
  const provider = models.active;
  const audioModel = () => {
    const chosen = provider();
    return chosen && receivesAudio(chosen) ? chosen : undefined;
  };

  const [accent, setAccent] = sig("");
  const message = (s: string, tint = "") => {
    setAccent(tint);
    say(s);
    clearTimeout(timer);
    timer = window.setTimeout(() => say(""), 3700);
  };
  function open(dialog: string, prompt = "", lane?: number) {
    setToolLane(lane);
    setPendingPrompt(prompt);
    setAudioIntent(undefined);
    setPopup(dialog);
  }
  function requestAudio(intent: AudioIntent, choose = false) {
    if (sessionLocked()) return;
    const check = intent === "Check model";
    if (!choose && (check ? provider() : audioModel())) return open(intent);
    if (!check && !import.meta.env.DEV && import.meta.env.VITE_CLOUD !== "1")
      return message("Use the hosted studio or dev server for audio models.");
    setAudioIntent(intent);
    setPopup("Model");
  }
  function selectModel(chosen: Provider) {
    const prompt = pendingPrompt();
    const intent =
      audioIntent() ??
      (!prompt && capture.review()?.failure && receivesAudio(chosen)
        ? "Review take"
        : undefined);
    if (intent && intent !== "Check model" && !receivesAudio(chosen)) return;
    batch(() => {
      if (intent === "Review take") capture.retarget(chosen);
      models.choose(chosen);
      open(intent ?? "");
    });
    if (prompt) void send(prompt, prompt !== q());
    else if (!intent && q()) refs.input.focus();
  }
  const error = (e: any) => message(e.message || String(e));
  let writeTimer = 0;
  const save = () => {
    clearTimeout(writeTimer);
    writeTimer = window.setTimeout(persist, 120);
  };
  const snapshot = (project: boolean): Snapshot => ({
    score: p(),
    project: project ? { name: title(), draft: q() } : undefined,
  });
  const inExample = () =>
    p() === example() &&
    title() === glint.name &&
    undo().at(-1)?.project !== undefined;
  function persist() {
    if (!writeTimer) return;
    clearTimeout(writeTimer);
    writeTimer = 0;
    try {
      // Previewing the example leaves the original project on disk until an edit.
      const original = inExample() ? undo().at(-1) : undefined;
      localStorage.phonon = JSON.stringify({
        score: original?.score ?? p(),
        name: original?.project?.name ?? title(),
        faders: gestures.faders,
      });
    } catch {
      message("Local storage unavailable. Export a project to save.");
    }
  }
  function laneChanged(before: Score, after: Score, i: number) {
    return (
      partChanged(before, after, i) ||
      before.effects[i] !== after.effects[i] ||
      before.levels[i] !== after.levels[i]
    );
  }
  // Remember only an unambiguous part. Undo restores its previous context.
  const recent = new WeakMap<Score, number>();
  const focus = (score: Score) => recent.get(score);
  const apply = (
    score: Score,
    action: "edit" | "history" | "load" | "audition" = "edit",
    lead?: number,
    onSound?: OnSound,
  ) =>
    batch(() => {
      gestures.commit();
      const before = p();
      // History already holds immutable scores with their exact lane identities
      // and follow-up focus. Rebuilding them would break both associations.
      if (action !== "history") score = reuseLanes(before, score);
      if (action === "edit" && before === score)
        throw Error("No change. Try describing the sound another way.");
      if (action !== "history" && before !== score) {
        if (action !== "load") {
          const touched = score.tracks.flatMap((lane, i) =>
            lane.length && laneChanged(before, score, i) ? [i] : [],
          );
          const last =
            lead ??
            (touched.length === 1
              ? touched[0]
              : !touched.length
                ? focus(before)
                : undefined);
          if (last !== undefined && score.tracks[last].length)
            recent.set(score, last);
        }
        U([...undo().slice(-49), snapshot(action === "load")]);
        R([]);
      }
      if (before.bpm !== score.bpm || before.bars !== score.bars) run++;
      set(score);
      const silent = !hasMusic(score);
      if (silent) play(false);
      if (action === "audition") {
        started = true;
        play(true);
      }
      if (
        silent ||
        action === "load" ||
        action === "audition" ||
        pos() >= steps(score)
      )
        jump(0, onSound);
      else syncAudio();
      save();
      const at = performance.now();
      score.tracks.forEach((_, i) => {
        if (laneChanged(before, score, i) || before.bpm !== score.bpm) {
          changed[i] = at;
          if (reducedMotion() || !score.tracks[i].length) return;
          for (const animation of lanes[i].getAnimations())
            if (animation.id === "edit") animation.cancel();
          lanes[i].animate(
            [
              { backgroundColor: colors[i] + "45" },
              { backgroundColor: "transparent" },
            ],
            { id: "edit", duration: 650, easing: "ease-out" },
          );
          // Draw a new part in from the left.
          if (!before.tracks[i].length)
            lanes[i].animate(
              { clipPath: ["inset(0 100% 0 0)", "inset(0)"] },
              { id: "edit", duration: 650, easing: "ease-out" },
            );
        }
      });
    });
  // A spoken undo belongs to the previous phrase even if the next one is
  // already recording. Only direct UI actions need to wait for capture.
  function moveHistory(back: boolean) {
    const from = back ? undo() : redo(),
      to = back ? redo() : undo();
    if (!from.length) return;
    message(back ? "Undone" : "Redone");
    const { score, project } = from.at(-1)!;
    batch(() => {
      (back ? U : R)(from.slice(0, -1));
      (back ? R : U)([...to, snapshot(!!project)]);
      if (project) {
        rename(project.name);
        write(project.draft);
      }
      apply(score, "history");
    });
  }
  function travel(back: boolean) {
    if (gestures.active()) return;
    if (!locked() && !capture.active()) moveHistory(back);
  }

  const gestures = createGestures(
    {
      score: p,
      locked: () => sessionLocked(),
      show(score) {
        // A new tempo or an undone one breaks the current pass of the loop.
        if (p().bpm !== score.bpm) run++;
        set(score);
        syncAudio();
      },
      record(base, score, lane = focus(base), extend) {
        batch(() => {
          set(score);
          if (lane !== undefined && score.tracks[lane].length)
            recent.set(score, lane);
          if (!extend) U([...undo().slice(-49), { score: base }]);
          R([]);
          if (!hasMusic(score) && playing()) {
            play(false);
            jump();
          } else syncAudio();
          save();
        });
      },
    },
    saved?.faders,
  );
  function playhead() {
    const elapsed = playing()
      ? Math.max(0, Math.min(35, performance.now() - sampled))
      : 0;
    return Math.min(steps(p()), pos() + (elapsed * p().bpm) / 15000);
  }
  // The step leaving the speakers at a moment in performance time.
  const heard = (at: number) =>
    pos() + toSteps(at - sampled - outputDelay(), p().bpm);
  const [clicking, setClicking] = sig(false);
  const audible = createMemo(() => (clicking() ? withClick(p()) : p()));
  function syncAudio(at?: number, onSound?: OnSound) {
    update(audible(), playing(), at, loop(), onSound);
  }
  function repeat(value: boolean) {
    setLoop(value);
    syncAudio();
  }
  function jump(n = 0, onSound?: OnSound) {
    run++;
    sampled = performance.now();
    peaks.fill(0);
    seek(n);
    syncAudio(n, onSound);
  }
  function restart() {
    started = true;
    play(true);
    jump();
  }
  const prepare = () =>
    init((meter) => {
      if (!playing()) return;
      if (!meter) {
        play(false);
        jump();
        return;
      }
      sampled = performance.now();
      for (let i = 0; i < names.length; i++)
        peaks[i] = Math.max(peaks[i], meter[i + 1]);
      seek(meter[0]);
    });
  async function toggle() {
    if (capture.manual() || capture.opening() || !hasMusic(p())) return;
    try {
      await prepare();
      sampled = performance.now();
      run++;
      play(!playing());
      syncAudio(!started || (playing() && pos() === 0) ? pos() : undefined);
      started = true;
    } catch (e) {
      error(e);
    }
  }
  async function transport(text: string) {
    if (text === "undo" || text === "redo") return moveHistory(text === "undo");
    if (text === "rewind") {
      jump();
      message("Rewound");
      return;
    }
    const shouldPlay = text === "play";
    if (shouldPlay && !hasMusic(p()))
      return message("Hum, beatbox or describe a part first.");
    if (playing() !== shouldPlay) await toggle();
    if (text === "stop") jump();
    message(shouldPlay ? "Playing" : text === "stop" ? "Stopped" : "Paused");
  }
  async function send(s = q(), preset = false) {
    if (!s.trim() || sessionLocked()) return;
    const chosen = provider();
    if (!chosen) {
      if (!preset || !q()) write(s);
      open("Model", s);
      return;
    }
    open("");
    if (!preset) write("");
    const before = p();
    const controller = new AbortController();
    const { signal } = controller;
    setPendingEdit(controller);
    try {
      wait(modelName(chosen.model) + " · Editing…");
      // Unlock Web Audio in the initiating gesture while the model works.
      const audio = prepare().then(
        () => true,
        () => false,
      );
      const next = await agent(before, s, chosen, {
        focus: focus(before),
        signal,
        onRetry: wait,
      });
      signal.throwIfAborted();
      if (before !== p() || chosen !== provider())
        throw Error("Project changed. Try again.");
      if ("transport" in next) {
        setPendingEdit(undefined);
        return await transport(next.transport);
      }
      const audition = auditionEdit(before, next, playing(), pos());
      const ready = audition && (await audio);
      signal.throwIfAborted();
      capture.edit(() => apply(next, ready ? "audition" : "edit"));
      const changed = names.flatMap((_, i) =>
        laneChanged(before, p(), i) ? [trackName(p(), i)] : [],
      );
      const summary = [
        changed.length > 2 ? changed.length + " tracks" : changed.join(" + "),
        before.bpm !== next.bpm ? next.bpm + " BPM" : "",
        before.bars !== next.bars
          ? next.bars + (next.bars === 1 ? " bar" : " bars")
          : "",
      ]
        .filter(Boolean)
        .join(" · ");
      message(
        audition && !ready
          ? "Music ready. Tap Play to listen."
          : summary || "Updated",
      );
    } catch (e) {
      if (!q() && (!preset || !signal.aborted)) write(s);
      if (signal.aborted) message("Edit canceled");
      else error(e);
    } finally {
      setPendingEdit(undefined);
      wait("");
    }
  }
  const capture = createCapture({
    playhead(at) {
      if (playing()) return { step: heard(at), run };
    },
    prepare,
    score: p,
    focus,
    message,
    pause() {
      play(false);
      jump();
    },
    provider,
    commit(score, lanes, model, part = score, onSound) {
      apply(
        score,
        lanes.length || auditionEdit(p(), score, playing(), pos())
          ? "audition"
          : "edit",
        lanes[0],
        onSound,
      );
      const summary = lanes.map((i) => trackName(score, i)).join(" with ");
      message(
        summary
          ? summary + " · " + part.bars + (part.bars === 1 ? " bar" : " bars")
          : model + " · Updated",
        colors[lanes[0]],
      );
    },
    transport,
  });
  const retryChoice = () => {
    const clip = capture.review();
    return clip?.limited ? retryModel(clip.provider) : undefined;
  };
  function recover(correction?: string, target?: Target) {
    const clip = capture.review(),
      chosen = retryChoice();
    if (!clip || !chosen || sessionLocked()) return;
    batch(() => {
      open("");
      capture.retarget(chosen);
      models.choose(chosen);
    });
    capture.retry(
      correction ?? clip.correction ?? "",
      target ?? clip.attempt?.target ?? clip.take.target,
      clip.attempt?.shape,
    );
  }
  const rec = capture.mode;
  const talkConsent = new WeakSet<Provider>();
  function talk() {
    const chosen = audioModel();
    if (chosen && talkConsent.has(chosen)) start("Talk");
    else requestAudio("Talk");
  }
  function start(m: Take | "Talk") {
    if (sessionLocked()) return;
    const chosen = audioModel();
    if (!chosen) return requestAudio(m === "Talk" ? "Talk" : "Capture");
    if (m === "Talk") talkConsent.add(chosen);
    open("");
    say("");
    void capture.begin(m);
  }
  const locked = () =>
    !!busy() || capture.working() || capture.opening() || capture.manual();
  const sessionLocked = () => locked() || capture.automatic();
  const finish = capture.finish;
  const stage = createStage({
    score: p,
    locked: sessionLocked,
    message,
    refs,
    gestures,
    transport: {
      playing,
      position: pos,
      playhead,
      prepare,
      seek(step) {
        if (playing() || step !== Math.floor(pos())) jump(step);
      },
    },
  });
  const instrument = createInstrument({
    score: p,
    locked: sessionLocked,
    message,
    gestures,
    undo: () => travel(true),
    focus: () => stage.editing() ?? focus(p()),
    transport: {
      prepare,
      playing,
      heard,
      toggle,
      roll() {
        setLoop(true);
        if (playing()) return syncAudio();
        restart();
      },
      restart,
      stop() {
        play(false);
        jump();
      },
      click(on) {
        if (on === clicking()) return;
        setClicking(on);
        syncAudio();
      },
    },
  });
  // The voice needs the stage.
  createEffect(() => {
    if (rec() || capture.opening()) stage.close();
  });
  function loadSession(score: Score, name: string) {
    open("");
    capture.discard();
    batch(() => {
      apply(score, "load");
      rename(name);
      write("");
    });
  }
  async function playExample() {
    if (sessionLocked() || hasMusic(p()) || capture.review() || redo().length)
      return;
    wait("Opening…");
    try {
      await prepare();
      batch(() => {
        const score = readScore(glint.score);
        play(true);
        started = true;
        loadSession(score, glint.name);
        setExample(p());
        message("Tap a track to edit its notes");
      });
    } catch (e) {
      error(e);
    } finally {
      wait("");
    }
  }
  type ImportMode = Target | "project" | "midi";
  let mode: ImportMode = "project";
  async function load() {
    const file = refs.file;
    const f = file.files?.[0];
    if (!f) return;
    const audio = mode !== "project" && mode !== "midi";
    const chosen = audioModel();
    if (audio && !chosen) {
      file.value = "";
      requestAudio("Capture");
      return;
    }
    let interrupted = document.hidden;
    const interrupt = () => {
      interrupted = true;
    };
    if (audio)
      document.addEventListener("visibilitychange", interrupt, { once: true });
    wait(
      audio && chosen
        ? modelName(chosen.model) + " · Interpreting…"
        : "Opening…",
    );
    open("");
    try {
      if (mode === "midi") {
        if (f.size > maxMidiBytes)
          throw Error("Choose a MIDI file up to 1 MB.");
        const score = readMidi(new Uint8Array(await f.arrayBuffer()));
        loadSession(
          score,
          f.name.replace(/\.midi?$/i, "").slice(0, 40) || "Untitled",
        );
        message(
          "MIDI opened · " +
            score.bars +
            (score.bars === 1 ? " bar" : " bars") +
            " · " +
            score.bpm +
            " BPM",
        );
      } else if (mode === "project") {
        const v = JSON.parse(await f.text());
        loadSession(
          readScore(v.score),
          String(v.name || "Untitled").slice(0, 40),
        );
      } else {
        await prepare();
        const buffer = await new OfflineAudioContext(
          1,
          1,
          44100,
        ).decodeAudioData(await f.arrayBuffer());
        if (interrupted || document.hidden || audioModel() !== chosen)
          throw Error("Import canceled. Open the audio again to send it.");
        await capture.music(
          mono(buffer).slice(0, buffer.sampleRate * 52),
          buffer.sampleRate,
          mode,
        );
      }
    } catch (e) {
      error(e);
    } finally {
      document.removeEventListener("visibilitychange", interrupt);
      file.value = "";
      wait("");
    }
  }
  function pick(m: ImportMode) {
    mode = m;
    const file = refs.file;
    file.accept =
      m === "project"
        ? ".phonon,.json"
        : m === "midi"
          ? ".mid,.midi,audio/midi,audio/x-midi"
          : "audio/*";
    file.click();
  }

  const meters: HTMLElement[] = [],
    lanes: HTMLElement[] = [],
    peaks = new Float32Array(names.length),
    changed = new Float64Array(names.length);
  onMount(() => {
    const { music, head, art } = refs;
    window.addEventListener("pagehide", persist);
    let width = music.clientWidth;
    const resize = new ResizeObserver(() => (width = music.clientWidth));
    resize.observe(music);
    let lastLevel = 0,
      lastX = -1;
    const lastMeters = new Float32Array(names.length);
    const history = new Float32Array(17);
    const dispose = sculpture(art, {
      score: p,
      playing,
      recording: capture.recording,
      busy: () => busy() || (capture.working() ? "Interpreting" : ""),
      resting: () => stage.editing() !== undefined || instrument.shown(),
      peaks,
      changed,
      frame(now, levels) {
        const lane = capture.target();
        trail.draw(
          now,
          capture.live,
          lane === "Auto" ? "#f3f1ea" : colors[destinations[lane]],
          reducedMotion(),
        );
        if (capture.automatic() && refs.bars && now - lastLevel > 37) {
          lastLevel = now;
          const strip = refs.bars;
          history.copyWithin(0, 1);
          history[history.length - 1] = capture.queued() ? 0 : micLevel();
          for (let i = 0; i < history.length; i++)
            (strip.children[i] as HTMLElement).style.transform =
              "scaleY(" + (0.09 + history[i] * 0.91) + ")";
        }
        if (!width) return;
        const x = (width * playhead()) / steps(p());
        if (x !== lastX) {
          head.style.transform = "translate3d(" + x + "px,0,0)";
          lastX = x;
        }
        for (let i = 0; i < names.length; i++) {
          if (levels[i] === lastMeters[i]) continue;
          meters[i].style.transform = "scaleX(" + levels[i] + ")";
          lastMeters[i] = levels[i];
        }
      },
    });
    // Above the ribbon, which draws its first frame after this returns.
    const trail = createTrail(art);
    onCleanup(() => {
      pendingEdit()?.abort();
      window.removeEventListener("pagehide", persist);
      persist();
      dispose();
      trail.dispose();
      resize.disconnect();
      window.onkeydown = null;

      clearTimeout(timer);
    });
    window.onkeydown = (e) => {
      if (instrument.shown()) return instrument.keydown(e);
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "k" &&
        !rec() &&
        !locked() &&
        (!popup() || popup() === "Model")
      ) {
        e.preventDefault();
        open(popup() ? "" : "Model");
        return;
      }
      if (
        !popup() &&
        (e.target as HTMLElement).tagName !== "INPUT" &&
        stage.key(e)
      ) {
        e.preventDefault();
        return;
      }
      if (e.key === "Escape") {
        if (popup()) open("");
        else if (pendingEdit()) pendingEdit()!.abort();
        else if (rec() || capture.opening() || capture.working())
          capture.cancel();
        else stage.close();
      }
      if ((e.target as HTMLElement).tagName === "INPUT" || popup()) return;
      if (
        e.code === "Space" &&
        (e.target as HTMLElement).matches("button:focus-visible")
      )
        return;
      if (e.repeat && e.code === "Space") {
        e.preventDefault();
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        rec() ? finish() : toggle();
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "z") {
        e.preventDefault();
        travel(!e.shiftKey);
      }
      if (e.key === "k" && !e.metaKey && !e.ctrlKey && !rec()) {
        e.preventDefault();
        instrument.open();
      }
      if (e.key === "/" && !rec()) {
        e.preventDefault();
        refs.input.focus();
      }
    };
  });

  const suggestions = () => {
    const score = p();
    if (!hasMusic(score))
      return ["Start a house beat", "Write a bassline", "Add a synth lead"];
    const parts = [
      "Add keys",
      "Add pads",
      "Add bass",
      "Add drums",
      "Add a synth",
    ];
    return [
      ...(score.tracks[4].length
        ? [score.synth === 1 ? "Use a synth lead" : "Make synth plucky"]
        : score.tracks[0].length
          ? ["Keys to synth"]
          : []),
      ...[3, 2, 4, 0, 1]
        .filter((i) => !score.tracks[i].length)
        .map((i) => parts[i]),
      score.tracks[3].length ? "Vary the beat" : "Add swing",
      score.bars < 8 ? "Double the loop" : "Change the groove",
      "Soften the keys",
    ].slice(0, 3);
  };
  return {
    p,
    focus,
    title,
    playing,
    pos,
    popup,
    open,
    toast,
    message,
    accent,
    q,
    write,
    undo,
    redo,
    busy,
    rec,
    loop,
    repeat,
    refs,
    provider,
    audioModel,
    locked,
    sessionLocked,
    start,
    travel,
    jump,
    toggle,
    send,
    finish,
    load,
    meters,
    lanes,
    suggestions,
    rename,
    models,
    save,
    loadSession,
    pick,
    wait,
    error,
    capture,
    audioIntent,
    pendingPrompt,
    pendingEdit,
    playExample,
    inExample,
    redoExample: () => !!example() && redo().at(-1)?.score === example(),
    toolLane,
    stage,
    instrument,
    playhead,
    gestures,
    requestAudio,
    talk,
    selectModel,
    retryChoice,
    recover,
  };
}
export type Studio = ReturnType<typeof createStudio>;
