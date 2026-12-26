import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Keeps the errors of Rust on screen.
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  build: {
    // The content security policy has no `data:`, so fonts must stay in files.
    assetsInlineLimit: 0,
    target: ["chrome111", "safari16.4"],
    // Otherwise a module that two chunks share may run before the first import of the page.
    rolldownOptions: { output: { strictExecutionOrder: true } },
  },
});
