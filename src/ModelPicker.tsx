import {
  createSignal,
  createMemo,
  For,
  Show,
  onMount,
  onCleanup,
} from "solid-js";
import { I } from "./Icon";
import {
  connect,
  customEndpoint,
  services,
  type Provider,
  type Vendor,
} from "./models.ts";
import { audioCapable } from "./performance.ts";
import type { Studio } from "./studio";

type Tab = Vendor | "custom";
const cloudBuild = import.meta.env.DEV || import.meta.env.VITE_CLOUD === "1";
const tabs: Tab[] = cloudBuild ? ["openai", "gemini", "custom"] : ["custom"];
const label = (id: Tab) => (id === "custom" ? "Custom" : services[id].label);
const tabOf = (p: Provider): Tab => ("vendor" in p ? p.vendor : "custom");
export function ModelPicker(props: { studio: Studio }) {
  const { models, open, refs } = props.studio;
  const initial = models.active();
  function selected(t: Vendor, model: string) {
    const p = models.active();
    return !!p && "vendor" in p && p.vendor === t && p.model === model;
  }
  const [tab, setTab] = createSignal<Tab>(
    initial ? tabOf(initial) : (tabs.find((t) => models.cloud(t)) ?? tabs[0]),
  );
  const [filter, setFilter] = createSignal("");
  const [error, fail] = createSignal("");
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
  function use(provider?: Provider) {
    models.choose(provider);
    close();
  }
  function inputError(e: unknown) {
    fail(e instanceof Error ? e.message : "Unable to connect.");
  }
  async function authorize(form: HTMLFormElement, vendor: Vendor) {
    if (pending()) return;
    const field = form.elements.namedItem("key") as HTMLInputElement;
    if (!field.value.trim()) return;
    const current = (controller = new AbortController());
    checking(true);
    fail("");
    try {
      const link = await connect(
        vendor,
        field.value,
        AbortSignal.any([current.signal, AbortSignal.timeout(12000)]),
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
      use(c);
    } catch (e) {
      inputError(e);
    }
  }
  onMount(() => {
    const place = () => {
      const box = refs.picker.getBoundingClientRect();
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
      aria-label="Choose model"
      ref={panel}
      oncancel={close}
      onClick={(e) => {
        if (e.target === panel) close();
      }}
    >
      <div class="tray">
        <h2>
          Model
          <button aria-label="Close" onClick={close}>
            <I n="close" />
          </button>
        </h2>
        <Show when={cloudBuild}>
          <div
            class="vendors"
            role="group"
            aria-label="Provider"
            style={{ "--tab": tabs.indexOf(tab()) }}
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
                          onClick={() => use(c)}
                        >
                          <span>{c.model}</span>
                          <small>{new URL(c.url).hostname}</small>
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
                        Use a trusted OpenAI-compatible server. Your browser
                        sends the key, prompt and score directly to it.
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
                        Session only. {label(t)} receives prompts and your
                        score. Talk shows what gets shared before you start. API
                        charges may apply.
                      </p>
                      <button class="action" disabled={pending()}>
                        {pending() ? "Finding models…" : "Find models"}
                      </button>
                    </form>
                  }
                >
                  {(c) => {
                    const results = createMemo(() => {
                      const search = filter().trim().toLowerCase();
                      return search
                        ? c.models.filter((m) =>
                            m.toLowerCase().includes(search),
                          )
                        : c.models;
                    });
                    return (
                      <>
                        <Show when={c.models.length > 5}>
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
                                use({ ...c, model: results()[0] });
                              }
                            }}
                          />
                        </Show>
                        <div
                          class="model-list"
                          style={{ "--rows": Math.min(5, c.models.length) }}
                        >
                          <For
                            each={results()}
                            fallback={<p>No matching models.</p>}
                          >
                            {(m) => (
                              <button
                                class="model-row"
                                aria-pressed={selected(t, m)}
                                onClick={() => use({ ...c, model: m })}
                              >
                                <span>{m}</span>
                                <small>
                                  {audioCapable(t, m) ? "Audio" : "Notes"}
                                </small>
                              </button>
                            )}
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
        <button
          class="model-row local-mode"
          aria-pressed={!models.active()}
          onClick={() => use()}
        >
          Local <small>Offline commands</small>
        </button>
      </div>
    </dialog>
  );
}
