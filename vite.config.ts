import { defineConfig } from 'vite';

// `pnpm dev` picks a free port for the server, so two projects can run at once.
const server = `http://127.0.0.1:${process.env.PORT || 3000}`;

export default defineConfig({
  build: { outDir: 'dist/web', emptyOutDir: true },
  server: {
    // In development Vite serves the page and passes the rest on to Fastify.
    proxy: { '/api': server, '/health': server },
  },
});
