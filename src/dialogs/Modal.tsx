import {
  createComputed,
  createEffect,
  createSignal,
  onMount,
  Show,
  type Accessor,
  type JSX,
} from "solid-js";
import { resize } from "../ui/motion.ts";

// A dialog that stays mounted while it animates out. Closing releases focus
// and the page right away. Contents see the last name until the panel is gone.
export function Modal<Name extends string>(props: {
  name: Name | "";
  class: string;
  label?: string;
  close: () => void;
  children: (name: Accessor<Name | "">) => JSX.Element;
}) {
  const [name, setName] = createSignal<Name | "">("");
  // A new visit gets fresh contents, even if the last one is still leaving.
  const [visit, setVisit] = createSignal<object>();
  createComputed<string>((last) => {
    if (props.name) {
      setName(() => props.name);
      if (!last) setVisit({});
    }
    return props.name;
  }, "");
  return (
    <Show when={visit()} keyed>
      {(current) => {
        let panel!: HTMLDialogElement;
        onMount(() => panel.showModal());
        createEffect(async () => {
          if (props.name) return;
          panel.close();
          await Promise.allSettled(
            panel.getAnimations().map((exit) => exit.finished),
          );
          if (visit() === current) setVisit(undefined);
        });
        resize(name, () => panel.firstElementChild as HTMLElement);
        return (
          <dialog
            ref={panel}
            class={props.class}
            aria-label={props.label ?? name()}
            oncancel={(e) => {
              e.preventDefault();
              props.close();
            }}
            onclick={(e) => {
              if (e.target === e.currentTarget) props.close();
            }}
          >
            {props.children(name)}
          </dialog>
        );
      }}
    </Show>
  );
}
