import {
  createSignal,
  createMemo,
  For,
  Show,
  onMount,
  onCleanup,
} from "solid-js";
import { I } from "./Icon";
import { flashLite, modelName } from "./catalog.ts";
import {
  connect,
  lastLimit,
  customEndpoint,
  services,
  receivesAudio,
  type Provider,
  type Vendor,
} from "./models.ts";
import { audioCapable } from "./performance.ts";
import type { Studio } from "./studio";

type Tab = Vendor | "custom";
const cloudBuild = import.meta.env.DEV || import.meta.env.VITE_CLOUD === "1";
const audioTabs: Vendor[] = ["gemini", "openai"];
const label = (id: Tab) => (id === "custom" ? "Custom" : services[id].label);
const tabOf = (p: Provider): Tab => ("vendor" in p ? p.vendor : "custom");
export function ModelPicker(props: { studio: Studio }) {
  const { models, open, refs, selectModel, audioIntent } = props.studio;
  const audioOnly = !!audioIntent() && audioIntent() !== "Check model";
  const initial = models.active();
  const tabs: Tab[] = !cloudBuild
    ? ["custom"]
    : audioOnly
      ? audioTabs
      : [...audioTabs, "custom"];
  const linked = tabs.find((t) =>
    t === "custom"
      ? models.custom().length > 0
      : models.cloud(t)?.models.some((m) => !audioOnly || audioCapable(t, m)),
  );
  function selected(t: Vendor, model: string) {
    const p = models.active();
    return !!p && "vendor" in p && p.vendor === t && p.model === model;
  }
  const [tab, setTab] = createSignal<Tab>(
    initial && (!audioOnly || receivesAudio(initial))
      ? tabOf(initial)
      : (linked ?? tabs[0]),
  );
  const [filter, setFilter] = createSignal("");
  const [error, fail] = createSignal("");
  const [notice, report] = createSignal("");
  const [pending, checking] = createSignal(false);
  const [customForm, showForm] = createSignal(!models.custom().length);
  let panel!: HTMLDialogElement;
  let controller: AbortController | undefined;
  const close = () => open("");
  function change(t: Tab) {
    if (t === tab()) return;
    controller?.abort();
    checking(false);
    fail("");
    setFilter("");
    setTab(t);
    showForm(!models.custom().length);
  }
  function inputError(e: unknown) {
    fail(e instanceof Error ? e.message : "Unable to connect.");
  }
  async function authorize(form: HTMLFormElement, vendor: Vendor) {
    if (pending()) return;
    const field = form.elements.namedItem("key") as HTMLInputElement;
    if (!field.value.trim()) return;
    const current = (controller = new AbortController());
    report("");
    checking(true);
    fail("");
    try {
      const link = await connect(
        vendor,
        field.value,
        AbortSignal.any([current.signal, AbortSignal.timeout(12000)]),
        report,
      );
      field.value = "";
      if (!current.signal.aborted) models.save(link);
    } catch (e) {
      if (!current.signal.aborted) inputError(e);
    } finally {
      if (!current.signal.aborted) checking(false);
    }
  }
  function addCustom(form: HTMLFormElement) {
    try {
      const data = new FormData(form);
      const c = {
        url: customEndpoint(String(data.get("url")).trim()),
        model: String(data.get("model")).trim(),
        key: String(data.get("key")).trim(),
      };
      if (!c.model) throw Error("Enter a model ID.");
      models.add(c);
      selectModel(c);
    } catch (e) {
      inputError(e);
    }
  }
  onMount(() => {
    const place = () => {
      // The note editor covers the model button. Rise from the prompt instead.
      const anchor = refs.picker.offsetParent ? refs.picker : refs.input;
      const box = anchor.getBoundingClientRect();
      panel.style.setProperty(
        "--right",
        Math.max(16, window.innerWidth - box.right - 8) + "px",
      );
      panel.style.setProperty(
        "--bottom",
        Math.max(20, window.innerHeight - box.top + 18) + "px",
      );
    };
    place();
    panel.showModal();
    window.addEventListener("resize", place);
    onCleanup(() => {
      window.removeEventListener("resize", place);
      controller?.abort();
      panel.close();
    });
  });
  return (
    <dialog
      class="picker"
      aria-label={audioOnly ? "Choose audio model" : "Choose model"}
      ref={panel}
      oncancel={close}
      onClick={(e) => {
        if (e.target === panel) close();
      }}
    >
      <div class="tray">
        <h2>
          {audioOnly
            ? "Audio model"
            : props.studio.pendingPrompt()
              ? "Select to send prompt"
              : "Model"}
          <button aria-label="Close" onClick={close}>
            <I n="close" />
          </button>
        </h2>
        <Show when={cloudBuild}>
          <div
            class="vendors"
            role="group"
            aria-label="Provider"
            style={{ "--tab": tabs.indexOf(tab()), "--tabs": tabs.length }}
          >
            <For each={tabs}>
              {(t) => (
                <button aria-pressed={tab() === t} onClick={() => change(t)}>
                  {label(t)}
                </button>
              )}
            </For>
          </div>
        </Show>
        <Show when={tab()} keyed>
          {(t) => (
            <div class="picker-body">
              {t === "custom" ? (
                <>
                  <For each={models.custom()}>
                    {(c) => (
                      <div class="custom-row">
                        <button
                          class="model-row"
                          aria-pressed={models.active() === c}
                          onClick={() => selectModel(c)}
                        >
                          <span>{c.model}</span>
                          <small>{new URL(c.url).hostname} · Text</small>
                        </button>
                        <button
                          aria-label={"Forget " + c.model}
                          onClick={() => {
                            models.remove(c);
                            if (!models.custom().length) showForm(true);
                          }}
                        >
                          <I n="close" />
                        </button>
                      </div>
                    )}
                  </For>
                  <Show
                    when={customForm()}
                    fallback={
                      <button class="model-row" onClick={() => showForm(true)}>
                        ＋ Add model
                      </button>
                    }
                  >
                    <form
                      method="dialog"
                      onSubmit={(e) => {
                        e.preventDefault();
                        addCustom(e.currentTarget);
                      }}
                    >
                      <input
                        aria-label="OpenAI-compatible URL"
                        type="url"
                        required
                        name="url"
                        placeholder="Base URL · https://…/v1"
                      />
                      <input
                        aria-label="Model ID"
                        required
                        name="model"
                        placeholder="Model ID"
                      />
                      <input
                        name="key"
                        aria-label="Custom API key"
                        type="password"
                        autocomplete="off"
                        placeholder="API key (optional)"
                      />
                      <p>
                        Text only. Use a trusted OpenAI-compatible server. It
                        receives your key, prompt and score.
                      </p>
                      <button class="action">Use model</button>
                    </form>
                  </Show>
                </>
              ) : (
                <Show
                  when={models.cloud(t)}
                  keyed
                  fallback={
                    <form
                      method="dialog"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void authorize(e.currentTarget, t);
                      }}
                    >
                      <div class="key-label">
                        <label for="vendor-key">
                          {t === "gemini" ? "Google AI Studio" : "OpenAI"} API
                          key
                        </label>
                        <a
                          target="_blank"
                          rel="noopener noreferrer"
                          href={services[t].keys}
                        >
                          Get key
                        </a>
                      </div>
                      <input
                        id="vendor-key"
                        name="key"
                        type="password"
                        required
                        autocomplete="off"
                        spellcheck={false}
                        disabled={pending()}
                        onInput={() => fail("")}
                        placeholder="Paste API key"
                      />
                      <p>
                        This server forwards your key and requests to {label(t)}
                        . Reload to disconnect. API charges may apply.
                      </p>
                      <button class="action" disabled={pending()}>
                        {pending()
                          ? notice() || "Finding models…"
                          : "Find models"}
                      </button>
                    </form>
                  }
                >
                  {(c) => {
                    const available = audioOnly
                      ? c.models.filter((m) => audioCapable(t, m))
                      : c.models;
                    const results = createMemo(() => {
                      const search = filter().trim().toLowerCase();
                      return search
                        ? available.filter((m) =>
                            (m + " " + modelName(m))
                              .toLowerCase()
                              .includes(search),
                          )
                        : available;
                    });
                    return (
                      <>
                        <Show when={available.length > 5}>
                          <input
                            type="search"
                            placeholder="Search models"
                            aria-label="Search models"
                            value={filter()}
                            onInput={(e) => setFilter(e.currentTarget.value)}
                            onKeyDown={(e) => {
                              if (
                                e.key === "Enter" &&
                                !e.isComposing &&
                                results().length === 1
                              ) {
                                e.preventDefault();
                                selectModel({ ...c, model: results()[0] });
                              }
                            }}
                          />
                        </Show>
                        <div
                          class="model-list"
                          style={{
                            "--rows": Math.min(5, available.length || 2),
                          }}
                        >
                          <For
                            each={results()}
                            fallback={
                              <p>
                                {available.length
                                  ? "No matching models. Try another name."
                                  : "This key has no compatible audio models. Try another provider or key."}
                              </p>
                            }
                          >
                            {(m) => {
                              const limit = lastLimit(c, m);
                              return (
                                <button
                                  class="model-row"
                                  title={m}
                                  aria-pressed={selected(t, m)}
                                  onClick={() =>
                                    selectModel({ ...c, model: m })
                                  }
                                >
                                  <span>{modelName(m)}</span>
                                  <small classList={{ limited: !!limit }}>
                                    {limit
                                      ? "Last try · " + limit
                                      : m === flashLite
                                        ? audioOnly
                                          ? "Recommended"
                                          : "Audio · Recommended"
                                        : audioCapable(t, m)
                                          ? "Audio"
                                          : "Text"}
                                  </small>
                                </button>
                              );
                            }}
                          </For>
                        </div>
                        <div class="key-label">
                          <small>
                            {results().length}{" "}
                            {results().length === 1 ? "model" : "models"}
                          </small>
                          <button
                            onClick={() => {
                              models.remove(c);
                              setFilter("");
                            }}
                          >
                            Disconnect
                          </button>
                        </div>
                      </>
                    );
                  }}
                </Show>
              )}
              <Show when={error()}>
                <p role="alert">{error()}</p>
              </Show>
            </div>
          )}
        </Show>
      </div>
    </dialog>
  );
}
