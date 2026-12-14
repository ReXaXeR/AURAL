import { defineConfig } from "vite";

export default defineConfig({
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: {
    target: "chrome120",
    rolldownOptions: { input: { settings: "index.html", overlay: "overlay.html" } },
  },
});
