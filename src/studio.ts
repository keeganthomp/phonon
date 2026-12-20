import { createModels, agent } from "./models.ts";
import { batch, createSignal as sig, onCleanup, onMount } from "solid-js";
import { demo, validate, command, names, type Score } from "./score.ts";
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
    saved = { score: validate(parsed.score), name: String(parsed.name) };
  } catch {
    saved = null;
  }
  const [p, set] = sig<Score>(saved?.score || demo()),
    [title, rename] = sig(saved?.name || "Midnight Drift"),
    [playing, play] = sig(false),
    [pos, seek] = sig(0),
    [popup, open] = sig(""),
    [toast, say] = sig(""),
    [q, write] = sig(""),
    [undo, U] = sig<Score[]>([]),
    [redo, R] = sig<Score[]>([]),
    [busy, wait] = sig(""),
    [talkPreference, setTalkPreference] = sig<boolean | undefined>(),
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
        throw Error(
          provider()
            ? "No change. Try describing the sound another way."
            : "No change. Try “110 BPM”, “mute pads” or connect a model.",
        );
      if (action !== "history") {
        U([...undo().slice(-49), before]);
        R([]);
      }
      set(score);
      if (action === "audition") {
        started = true;
        play(true);
      }
      if (action === "load" || action === "audition") jump();
      else update(score, playing());
      save();
      const at = performance.now();
      const globalChange =
        before.bpm !== score.bpm ||
        before.bright !== score.bright ||
        before.wet !== score.wet;
      score.tracks.forEach((track, i) => {
        const same = track === before.tracks[i];
        if (
          !same ||
          before.levels[i] !== score.levels[i] ||
          (i === 0 && score.style !== before.style) ||
          globalChange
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
    if (!from.length || capture.manual() || busy()) return;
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
      if (!loop() && pos() > 120 && n < 5) {
        play(false);
        jump();
        return;
      }
      seek(n);
    });
  async function toggle() {
    if (capture.manual() || capture.opening()) return;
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
  async function send(s = q(), preset = false) {
    if (!s.trim() || busy() || capture.manual() || capture.opening()) return;
    open("");
    if (!preset) write("");
    if (/^undo$/i.test(s)) return travel(true);
    if (/^redo$/i.test(s)) return travel(false);
    const before = p();
    try {
      const chosen = provider();
      wait(chosen ? chosen.model + " · Editing…" : "Composing…");
      const next = chosen ? await agent(before, s, chosen) : command(before, s);
      if (before !== p()) throw Error("Project changed. Try again.");
      apply(next);
      message(chosen ? chosen.model + " · " + s : s);
    } catch (e) {
      if (!preset) write(s);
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
      apply(score, lanes.length ? "audition" : "edit");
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
        (model ? model + " · " : "") + (summary || "Updated"),
        colors[lanes[0]],
      );
    },
    async command(intent) {
      const text = intent.text;
      if (intent.kind === "transport") {
        if (text === "undo" || text === "redo") travel(text === "undo");
        else if (text === "rewind") {
          jump();
          message("Rewound");
        } else {
          const shouldPlay = !["pause", "stop"].includes(text);
          if (playing() !== shouldPlay) await toggle();
          if (text === "stop") jump();
          message(shouldPlay ? "Playing" : "Paused");
        }
      } else if (intent.kind === "agent" && !provider())
        message("Connect a model to use freeform voice edits.");
      else await send(text, true);
    },
  });
  const rec = capture.mode;
  function start(m: Take | "Talk", speech = false) {
    if (locked()) return;
    open("");
    say("");
    if (m === "Talk" && !provider()) setTalkPreference(speech);
    void capture.begin(m, speech);
  }
  const locked = () =>
    !!busy() || capture.working() || capture.opening() || capture.manual();
  const sessionLocked = () => locked() || capture.automatic();
  const finish = capture.finish;
  function loadSession(score: Score, name: string) {
    open("");
    rename(name);
    apply(score, "load");
  }
  let mode: Take | "project" = "project";
  async function load() {
    const file = refs.file;
    const f = file.files?.[0];
    if (!f) return;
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
          validate(v.score),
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
        const step = Math.min(128, pos() + (elapsed * p().bpm) / 15000);
        head.style.transform =
          "translate3d(" + (width * step) / 128 + "px,0,0)";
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
        else if (rec() || capture.opening()) finish();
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
      if ((e.metaKey || e.ctrlKey) && e.key === "z") {
        e.preventDefault();
        travel(!e.shiftKey);
      }
      if (e.key === "/") {
        e.preventDefault();
        input.focus();
      }
    };
  });

  const suggestions = () =>
    !p().tracks.some((t) => t.length)
      ? ["Add keys", "Add bass", "Add a house beat"]
      : [
          p().bpm === 112 ? "96 BPM" : "112 BPM",
          p().wet > 0.5 ? "Dry" : "More space",
          p().levels[1] ? "Mute pads" : "Unmute pads",
        ];
  return {
    p,
    title,
    playing,
    pos,
    popup,
    open,
    toast,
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
    talkPreference,
  };
}
export type Studio = ReturnType<typeof createStudio>;
