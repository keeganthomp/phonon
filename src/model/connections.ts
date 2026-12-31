import { batch, createEffect, createSignal, on } from "solid-js";
import { isMap } from "../score/command.ts";
import { audioCapable, comparisonIds, type Vendor } from "./catalog.ts";
import {
  receivesAudio,
  type Cloud,
  type Custom,
  type Provider,
} from "./models.ts";

type Saved = {
  links: Cloud[];
  custom: Custom[];
  active?: { model: string; from: string };
};

// Where a provider came from: a vendor's name or an endpoint's address.
const source = (c: Cloud | Custom) => ("vendor" in c ? c.vendor : c.url);
const isText = (x: unknown): x is string => typeof x === "string";

const isCloud = (c: unknown): c is Cloud =>
  isMap(c) &&
  (c.vendor === "openai" || c.vendor === "gemini") &&
  isText(c.ticket) &&
  Array.isArray(c.models) &&
  c.models.every(isText) &&
  typeof c.expires === "number" &&
  c.expires > Date.now();
const isCustom = (c: unknown): c is Custom =>
  isMap(c) && isText(c.url) && isText(c.model) && c.key === "";

const key = "phonon.models";
const list = <T>(value: unknown, valid: (item: unknown) => item is T) =>
  Array.isArray(value) ? value.filter(valid) : [];

// Connections outlive a reload until the server's ticket expires. The page
// never stores a key: a ticket is encrypted and only works on this site for
// the person who made it, and endpoints with a key of their own stay in memory.
function read(): Saved {
  try {
    const saved: unknown = JSON.parse(localStorage[key]);
    if (isMap(saved)) {
      const { active } = saved;
      return {
        links: list(saved.links, isCloud),
        custom: list(saved.custom, isCustom),
        active:
          isMap(active) && isText(active.model) && isText(active.from)
            ? { model: active.model, from: active.from }
            : undefined,
      };
    }
  } catch {
    /* Nothing saved, or storage is off. */
  }
  return { links: [], custom: [] };
}
function write(saved: Saved) {
  try {
    if (saved.links.length || saved.custom.length)
      localStorage[key] = JSON.stringify(saved);
    else localStorage.removeItem(key);
  } catch {
    /* The connection still works until the tab closes. */
  }
}

function restore({ links, custom, active }: Saved): Provider | undefined {
  if (!active) return;
  const { model, from } = active;
  const link = links.find((c) => c.vendor === from && c.models.includes(model));
  if (link) return { ...link, model };
  return custom.find((c) => c.url === from && c.model === model);
}

export function createModels() {
  const saved = read();
  const [active, choose] = createSignal(restore(saved));
  const [links, setLinks] = createSignal(saved.links);
  const [custom, setCustom] = createSignal(saved.custom);
  const cloud = (vendor: Vendor | "custom") =>
    links().find((x) => x.vendor === vendor);
  createEffect(
    on(
      [active, links, custom],
      ([chosen, links, custom]) =>
        write({
          links,
          custom: custom.filter((c) => !c.key),
          active: chosen && { model: chosen.model, from: source(chosen) },
        }),
      { defer: true },
    ),
  );
  function disconnect(vendor: Vendor) {
    batch(() => {
      setLinks((prev) => prev.filter((x) => x.vendor !== vendor));
      const p = active();
      if (p && "vendor" in p && p.vendor === vendor) choose(undefined);
    });
  }
  return {
    active,
    choose,
    custom,
    cloud,
    disconnect,
    save(c: Cloud) {
      setLinks((prev) => [...prev.filter((p) => p.vendor !== c.vendor), c]);
    },
    // Say once per connection what Talk sends. After that it opens in one tap.
    consented: (vendor: Vendor) => !!cloud(vendor)?.consented,
    consent(vendor: Vendor) {
      setLinks((prev) =>
        prev.map((c) => (c.vendor === vendor ? { ...c, consented: true } : c)),
      );
    },
    add(c: Custom) {
      setCustom((prev) => [
        c,
        ...prev.filter((x) => x.url !== c.url || x.model !== c.model),
      ]);
    },
    forget(c: Custom) {
      batch(() => {
        setCustom((prev) => prev.filter((x) => x !== c));
        if (active() === c) choose(undefined);
      });
    },
  };
}
export type Models = ReturnType<typeof createModels>;

// Keep the comparison short. Resolve IDs only against the user's connected
// providers, including dated Astra snapshots when the alias is unavailable.
export function comparisonModels(models: Models) {
  const choices: Provider[] = [];
  const active = models.active();
  if (active && receivesAudio(active)) choices.push(active);
  for (const vendor of ["openai", "gemini"] as const) {
    const cloud = models.cloud(vendor);
    if (!cloud) continue;
    const ids = cloud.models.filter((id) => audioCapable(vendor, id));
    const candidates = comparisonIds[vendor].filter((id) => ids.includes(id));
    const fallback = ids.find((id) => !candidates.includes(id));
    if (fallback && !candidates.includes(comparisonIds[vendor][0]))
      candidates.unshift(fallback);
    for (const model of candidates)
      if (!choices.some((c) => c.model === model))
        choices.push({ ...cloud, model });
  }
  return choices;
}
