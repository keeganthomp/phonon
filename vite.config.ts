import { localModels } from "./server/dev.mjs";
import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import { viteSingleFile } from "vite-plugin-singlefile";
export default defineConfig({
  plugins: [
    solid(),
    viteSingleFile(),
    { name: "phonon-models", configureServer: localModels },
  ],
  server: { port: 5173, strictPort: true },
  build: { target: "es2022" },
});
