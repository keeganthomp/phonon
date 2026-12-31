import { createSignal, onCleanup } from "solid-js";

export type MidiEvent =
  | { type: "on"; key: number; velocity: number }
  | { type: "off"; key: number }
  | { type: "pedal"; down: boolean };

const sustain = 64;

export function readMessage(data: Uint8Array): MidiEvent | undefined {
  const [status, key, value] = data;
  const kind = status & 0xf0;
  if (kind === 0x90 && value) return { type: "on", key, velocity: value / 127 };
  if (kind === 0x80 || kind === 0x90) return { type: "off", key };
  if (kind === 0xb0 && key === sustain)
    return { type: "pedal", down: value >= 64 };
}

type State =
  | { status: "unsupported" | "idle" | "asking" | "blocked" }
  | { status: "on"; devices: string[] };

// Hardware keyboards. The browser asks for permission once, so wait for a tap
// unless it was already granted.
export function createMidiInput(
  receive: (event: MidiEvent, at: number) => void,
) {
  const [state, setState] = createSignal<State>({
    status: "requestMIDIAccess" in navigator ? "idle" : "unsupported",
  });
  let access: MIDIAccess | undefined,
    listening = false;

  const hear = ({ data, timeStamp }: MIDIMessageEvent) => {
    const event = data && readMessage(data);
    if (event) receive(event, timeStamp);
  };
  function attach() {
    if (!access) return;
    const inputs = [...access.inputs.values()];
    for (const input of inputs) input.onmidimessage = listening ? hear : null;
    setState({
      status: "on",
      devices: inputs
        .filter((input) => input.state === "connected")
        .map((input) => input.name ?? "MIDI keyboard"),
    });
  }
  async function connect() {
    if (access || state().status !== "idle") return;
    setState({ status: "asking" });
    try {
      access = await navigator.requestMIDIAccess();
      access.onstatechange = attach;
      attach();
    } catch {
      setState({ status: "blocked" });
    }
  }
  async function start() {
    listening = true;
    if (access) return attach();
    if (state().status !== "idle") return;
    try {
      const granted = await navigator.permissions.query({
        name: "midi" as PermissionName,
      });
      if (granted.state === "granted") await connect();
    } catch {
      // Without a permission query, the button still asks.
    }
  }
  function stop() {
    listening = false;
    if (access) attach();
  }
  onCleanup(() => {
    stop();
    if (access) access.onstatechange = null;
  });
  return { state, connect, start, stop };
}
