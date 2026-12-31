import { modelName } from "../model/catalog.ts";
import type { Provider } from "../model/models.ts";
import type { Target } from "../model/take.ts";
import { maxMidiBytes, readMidi } from "../score/midi.ts";
import { readScore, type Score } from "../score/score.ts";
import { count } from "../ui/text.ts";

export type ImportMode = Target | "project" | "midi";
type Session = {
  input: () => HTMLInputElement;
  audioModel: () => Provider | undefined;
  chooseModel: () => void;
  prepare: () => Promise<void>;
  open: (score: Score, name: string) => void;
  closeDialog: () => void;
  interpret: (samples: Float32Array, sr: number, to: Target) => Promise<void>;
  message: (text: string) => void;
  error: (error: unknown) => void;
  // Name what is happening, or clear it.
  wait: (text: string) => void;
};

const accepts = {
  project: ".phonon,.json",
  midi: ".mid,.midi,audio/midi,audio/x-midi",
  audio: "audio/*",
};
const maxName = 40;
const maxSeconds = 52;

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

// Opens projects, MIDI files and recordings through one file input.
export function createImporter(session: Session) {
  const { input, audioModel, message, wait } = session;
  let mode: ImportMode = "project";

  async function openMidi(file: File) {
    if (file.size > maxMidiBytes) throw Error("Choose a MIDI file up to 1 MB.");
    const score = readMidi(new Uint8Array(await file.arrayBuffer()));
    const name = file.name.replace(/\.midi?$/i, "").slice(0, maxName);
    session.open(score, name || "Untitled");
    message(`MIDI opened · ${count(score.bars, "bar")} · ${score.bpm} BPM`);
  }
  async function openProject(file: File) {
    const { score, name } = JSON.parse(await file.text());
    session.open(
      readScore(score),
      String(name || "Untitled").slice(0, maxName),
    );
  }
  async function openAudio(file: File, to: Target, chosen: Provider) {
    let interrupted = document.hidden;
    const interrupt = () => {
      interrupted = true;
    };
    document.addEventListener("visibilitychange", interrupt, { once: true });
    try {
      await session.prepare();
      const context = new OfflineAudioContext(1, 1, 44100);
      const buffer = await context.decodeAudioData(await file.arrayBuffer());
      if (interrupted || document.hidden || audioModel() !== chosen)
        throw Error("Import canceled. Open the audio again to send it.");
      const { sampleRate } = buffer;
      const samples = mono(buffer).slice(0, sampleRate * maxSeconds);
      await session.interpret(samples, sampleRate, to);
    } finally {
      document.removeEventListener("visibilitychange", interrupt);
    }
  }

  return {
    pick(next: ImportMode) {
      mode = next;
      const file = input();
      file.accept =
        next === "project" || next === "midi" ? accepts[next] : accepts.audio;
      file.click();
    },
    async load() {
      const field = input();
      const file = field.files?.[0];
      if (!file) return;
      const chosen = audioModel();
      const kind = mode;
      let label = "Opening…";
      let work: () => Promise<void>;
      if (kind === "midi") work = () => openMidi(file);
      else if (kind === "project") work = () => openProject(file);
      else if (chosen) {
        label = modelName(chosen.model) + " · Interpreting…";
        work = () => openAudio(file, kind, chosen);
      } else {
        field.value = "";
        return session.chooseModel();
      }
      wait(label);
      session.closeDialog();
      try {
        await work();
      } catch (e) {
        session.error(e);
      } finally {
        field.value = "";
        wait("");
      }
    },
  };
}
