import { createModels, agent, receivesAudio, type Provider } from "./models.ts";
import { batch, createSignal as sig, onCleanup, onMount } from "solid-js";
import {
  emptyScore,
  readScore,
  names,
  hasMusic,
  steps,
  type Score,
} from "./score.ts";
import { init, update, micLevel } from "./audio";
import { createCapture } from "./capture";
import type { Take } from "./performance.ts";
import { reuseLanes } from "./schedule.ts";
import { colors } from "./palette";
import { sculpture } from "./art";

export function createStudio() {
  let saved: { score: Score; name: string } | null,
    sampled = 0,
    started = false;
  try {
    const parsed = JSON.parse(localStorage.phonon);
    saved = { score: readScore(parsed.score), name: String(parsed.name) };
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
    [undo, U] = sig<Score[]>([]),
    [redo, R] = sig<Score[]>([]),
    [busy, wait] = sig(""),
    [pendingPrompt, setPendingPrompt] = sig(""),
    [audioIntent, setAudioIntent] = sig<"Talk" | "Capture">(),
    [loop, repeat] = sig(true);
  const refs = {} as {
    art: HTMLDivElement;
    bars?: HTMLDivElement;
    picker: HTMLButtonElement;
    input: HTMLInputElement;
    file: HTMLInputElement;
    music: HTMLDivElement;
    head: HTMLDivElement;
  };
  let timer: number;
  const models = createModels();
  const provider = models.active;

  const [accent, setAccent] = sig("");
  const message = (s: string, tint = "") => {
    setAccent(tint);
    say(s);
    clearTimeout(timer);
    timer = window.setTimeout(() => say(""), 3700);
  };
  function open(dialog: string, prompt = "") {
    setPendingPrompt(prompt);
    setAudioIntent(undefined);
    setPopup(dialog);
  }
  function requestAudio(intent: "Talk" | "Capture", choose = false) {
    if (sessionLocked()) return;
    const selected = provider();
    if (!choose && selected && receivesAudio(selected)) return open(intent);
    if (!import.meta.env.DEV && import.meta.env.VITE_CLOUD !== "1")
      return message("Use the hosted studio or dev server for audio models.");
    setAudioIntent(intent);
    setPopup("Model");
  }
  function selectModel(chosen: Provider) {
    const intent = audioIntent();
    const prompt = pendingPrompt();
    if (intent && !receivesAudio(chosen)) return;
    models.choose(chosen);
    open(intent ?? "");
    if (prompt) void send(prompt, prompt !== q());
    else if (!intent && q()) refs.input.focus();
  }
  const error = (e: any) => message(e.message || String(e));
  let writeTimer = 0;
  const save = () => {
    clearTimeout(writeTimer);
    writeTimer = window.setTimeout(persist, 120);
  };
  function persist() {
    if (!writeTimer) return;
    clearTimeout(writeTimer);
    writeTimer = 0;
    try {
      localStorage.phonon = JSON.stringify({ score: p(), name: title() });
    } catch {
      message("Local storage unavailable. Export a project to save.");
    }
  }
  const apply = (
    score: Score,
    action: "edit" | "history" | "load" | "audition" = "edit",
  ) =>
    batch(() => {
      const before = p();
      score = reuseLanes(before, score);
      if (action === "edit" && before === score)
        throw Error("No change. Try describing the sound another way.");
      if (action !== "history") {
        U([...undo().slice(-49), before]);
        R([]);
      }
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
        jump();
      else update(score, playing());
      save();
      const at = performance.now();
      score.tracks.forEach((track, i) => {
        const same = track === before.tracks[i];
        if (
          !same ||
          before.levels[i] !== score.levels[i] ||
          (i === 0 && score.style !== before.style) ||
          before.effects[i] !== score.effects[i] ||
          before.bpm !== score.bpm
        ) {
          changed[i] = at;
          for (const animation of lanes[i].getAnimations())
            if (animation.id === "edit") animation.cancel();
          lanes[i].animate(
            [
              { backgroundColor: colors[i] + "45" },
              { backgroundColor: "transparent" },
            ],
            { id: "edit", duration: 650, easing: "ease-out" },
          );
        }
      });
    });
  function travel(back: boolean) {
    const from = back ? undo() : redo(),
      to = back ? redo() : undo();
    if (!from.length || capture.manual()) return;
    message(back ? "Undone" : "Redone");
    (back ? U : R)(from.slice(0, -1));
    (back ? R : U)([...to, p()]);
    apply(from.at(-1)!, "history");
  }
  function jump(n = 0) {
    sampled = performance.now();
    peaks.fill(0);
    seek(n);
    update(p(), playing(), n);
  }
  const prepare = () =>
    init((meter) => {
      if (!playing()) return;
      const n = meter[0];
      sampled = performance.now();
      for (let i = 0; i < names.length; i++)
        peaks[i] = Math.max(peaks[i], meter[i + 1]);
      if (!loop() && pos() > steps(p()) - 4 && n < 4) {
        play(false);
        jump();
        return;
      }
      seek(n);
    });
  async function toggle() {
    if (capture.manual() || capture.opening() || !hasMusic(p())) return;
    try {
      await prepare();
      sampled = performance.now();
      play(!playing());
      update(
        p(),
        playing(),
        !started || (playing() && pos() === 0) ? pos() : undefined,
      );
      started = true;
    } catch (e) {
      error(e);
    }
  }
  async function transport(text: string) {
    if (text === "undo" || text === "redo") return travel(text === "undo");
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
  const auditionEdit = (before: Score, next: Score) =>
    next.tracks.some(
      (lane, i) =>
        lane.length &&
        lane !== before.tracks[i] &&
        (!playing() || !hasMusic(before) || lane.every(([at]) => at < pos())),
    );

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
    try {
      wait(chosen.model + " · Editing…");
      // Unlock Web Audio in the initiating gesture while the model works.
      const audio = prepare().then(
        () => true,
        () => false,
      );
      const next = await agent(before, s, chosen);
      if (before !== p() || chosen !== provider())
        throw Error("Project changed. Try again.");
      if ("transport" in next) return await transport(next.transport);
      const audition = auditionEdit(before, next);
      const ready = audition && (await audio);
      apply(next, ready ? "audition" : "edit");
      message(
        audition && !ready
          ? "Music ready. Tap Play to listen."
          : chosen.model + " · " + s,
      );
    } catch (e) {
      if (!preset || !q()) write(s);
      error(e);
    } finally {
      wait("");
    }
  }
  const capture = createCapture({
    prepare,
    score: p,
    message,
    pause() {
      play(false);
      jump();
    },
    provider,
    commit(score, lanes, model) {
      apply(
        score,
        lanes.length || auditionEdit(p(), score) ? "audition" : "edit",
      );
      const summary = lanes
        .map((lane) => {
          const count = score.tracks[lane].length;
          return (
            names[lane] +
            " · " +
            count +
            (lane === 3 ? " hit" : " note") +
            (count === 1 ? "" : "s")
          );
        })
        .join(" + ");
      message(
        summary
          ? summary + " · " + score.bars + (score.bars === 1 ? " bar" : " bars")
          : model + " · Updated",
        colors[lanes[0]],
      );
    },
    transport,
  });
  const rec = capture.mode;
  function start(m: Take | "Talk") {
    if (sessionLocked()) return;
    const chosen = provider();
    if (!chosen || !receivesAudio(chosen))
      return requestAudio(m === "Talk" ? "Talk" : "Capture");
    open("");
    say("");
    void capture.begin(m);
  }
  const locked = () =>
    !!busy() || capture.working() || capture.opening() || capture.manual();
  const sessionLocked = () => locked() || capture.automatic();
  const finish = capture.finish;
  function loadSession(score: Score, name: string) {
    open("");
    capture.discard();
    rename(name);
    apply(score, "load");
  }
  let mode: Take | "project" = "project";
  async function load() {
    const file = refs.file;
    const f = file.files?.[0];
    if (!f) return;
    const chosen = provider();
    if (mode !== "project" && (!chosen || !receivesAudio(chosen))) {
      file.value = "";
      requestAudio("Capture");
      return;
    }
    wait(
      mode !== "project" && provider()
        ? provider()!.model + " · Interpreting…"
        : "Opening…",
    );
    open("");
    try {
      if (mode === "project") {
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
        await capture.music(
          buffer.getChannelData(0).slice(0, buffer.sampleRate * 52),
          buffer.sampleRate,
          mode,
        );
      }
    } catch (e) {
      error(e);
    } finally {
      file.value = "";
      wait("");
    }
  }
  function pick(m: Take | "project") {
    mode = m;
    const file = refs.file;
    file.accept = m === "project" ? ".phonon,.json" : "audio/*";
    file.click();
  }

  const meters: HTMLElement[] = [],
    lanes: HTMLElement[] = [],
    peaks = new Float32Array(names.length),
    changed = new Float64Array(names.length);
  onMount(() => {
    const { music, head, art, input } = refs;
    window.addEventListener("pagehide", persist);
    let width = music.clientWidth;
    const resize = new ResizeObserver(() => (width = music.clientWidth));
    resize.observe(music);
    let lastLevel = 0;
    const history = new Float32Array(17);
    const dispose = sculpture(art, {
      score: p,
      playing,
      recording: capture.recording,
      busy: () => busy() || (capture.working() ? "Interpreting" : ""),
      peaks,
      changed,
      frame(now, levels) {
        if (capture.automatic() && refs.bars && now - lastLevel > 37) {
          lastLevel = now;
          const strip = refs.bars;
          history.copyWithin(0, 1);
          history[history.length - 1] = micLevel();
          for (let i = 0; i < history.length; i++)
            (strip.children[i] as HTMLElement).style.transform =
              "scaleY(" + (0.09 + history[i] * 0.91) + ")";
        }
        const elapsed = playing()
          ? Math.max(0, Math.min(35, now - sampled))
          : 0;
        const end = steps(p());
        const step = Math.min(end, pos() + (elapsed * p().bpm) / 15000);
        head.style.transform =
          "translate3d(" + (width * step) / end + "px,0,0)";
        for (let i = 0; i < names.length; i++)
          meters[i].style.transform = "scaleX(" + levels[i] + ")";
      },
    });
    onCleanup(() => {
      window.removeEventListener("pagehide", persist);
      persist();
      dispose();
      resize.disconnect();
      window.onkeydown = null;

      clearTimeout(timer);
    });
    window.onkeydown = (e) => {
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
      if (e.key === "Escape") {
        if (popup()) open("");
        else if (rec() || capture.opening() || capture.working())
          capture.cancel();
      }
      if ((e.target as HTMLElement).tagName === "INPUT" || popup()) return;
      if (e.repeat && e.code === "Space") {
        e.preventDefault();
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        rec() ? finish() : toggle();
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "z" && !locked()) {
        e.preventDefault();
        travel(!e.shiftKey);
      }
      if (e.key === "/") {
        e.preventDefault();
        input.focus();
      }
    };
  });

  const suggestions = () => {
    const score = p();
    if (!hasMusic(score))
      return ["Start a house beat", "Write a bassline", "Add soft keys"];
    const parts = ["Add keys", "Add pads", "Add bass", "Add drums"];
    return [
      ...[3, 2, 0, 1]
        .filter((i) => !score.tracks[i].length)
        .map((i) => parts[i]),
      score.tracks[3].length ? "Vary the beat" : "Add swing",
      score.bars < 8 ? "Double the loop" : "Change the groove",
      "Soften the keys",
    ].slice(0, 3);
  };
  return {
    p,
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
    requestAudio,
    selectModel,
  };
}
export type Studio = ReturnType<typeof createStudio>;
