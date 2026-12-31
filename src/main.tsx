import { render } from "solid-js/web";
import { App } from "./studio/App.tsx";
import { arrive } from "./ui/motion.ts";
import "./styles/index.css";

const root = document.getElementById("app")!;
// The fonts ship inside the page, so this takes a moment at most. Waiting means
// text never changes shape, and the canvases can draw with them too.
await Promise.allSettled(
  ["1em Inter", "1em Plex"].map((font) => document.fonts.load(font)),
);
render(() => <App />, root);
void arrive(root);
