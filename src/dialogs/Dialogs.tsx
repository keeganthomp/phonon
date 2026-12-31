import { Match, Show, Switch } from "solid-js";
import type { Studio } from "../studio/studio.ts";
import { I } from "../ui/Icon.tsx";
import { Capture } from "./Capture.tsx";
import { Export } from "./Export.tsx";
import { Modal } from "./Modal.tsx";
import { ModelCheck } from "./ModelCheck.tsx";
import { ModelPicker } from "./ModelPicker.tsx";
import { Project } from "./Project.tsx";
import { QuickStart } from "./QuickStart.tsx";
import { Review } from "./Review.tsx";
import { Tools } from "./Tools.tsx";

export function Dialogs(props: { studio: Studio }) {
  const { audioIntent, audioModel, capture, close, popup, provider } =
    props.studio;
  const picking = () => popup() === "Model";
  return (
    <>
      <Modal class="overlay" name={picking() ? "" : popup()} close={close}>
        {(name) => (
          <aside>
            <h2>
              {name()}
              <button aria-label="Close" onclick={close}>
                <I n="close" />
              </button>
            </h2>
            <Switch>
              <Match
                when={name() === "Review take" || name() === "Compare models"}
              >
                <Show
                  when={capture.review()}
                  fallback={
                    <p>Recording cleared. Start a new take with Talk.</p>
                  }
                >
                  <Review studio={props.studio} />
                </Show>
              </Match>
              <Match when={name() === "Tools"}>
                <Tools studio={props.studio} />
              </Match>
              <Match when={name() === "Project"}>
                <Project studio={props.studio} />
              </Match>
              <Match when={name() === "Export"}>
                <Export studio={props.studio} />
              </Match>
              <Match
                when={
                  (name() === "Talk" || name() === "Capture") && audioModel()
                }
                keyed
              >
                {(model) => (
                  <Capture
                    studio={props.studio}
                    model={model}
                    talk={name() === "Talk"}
                  />
                )}
              </Match>
              <Match when={name() === "Check model" && provider()} keyed>
                {(provider) => (
                  <ModelCheck studio={props.studio} provider={provider} />
                )}
              </Match>
              <Match when={name() === "Quick start"}>
                <QuickStart studio={props.studio} />
              </Match>
            </Switch>
          </aside>
        )}
      </Modal>
      <Modal
        class="picker"
        name={picking() ? "Model" : ""}
        label={audioIntent() ? "Choose audio model" : "Choose model"}
        close={close}
      >
        {() => <ModelPicker studio={props.studio} />}
      </Modal>
    </>
  );
}
