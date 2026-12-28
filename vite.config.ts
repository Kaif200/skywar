import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

// Set by `npm run online:lan`. Browsers only allow the webcam on secure pages, except on localhost.
const lan = !!process.env.SKY_LAN;
const server = `http://127.0.0.1:${process.env.SKY_PORT || 8000}`;
const proxy = { '/ws': { target: server, ws: true }, '/api': { target: server } };

export default defineConfig({
  // GitHub Pages serves the game from /<repo>/; set by the deploy workflow.
  base: process.env.BASE_PATH || '/',
  plugins: [react(), tailwindcss(), ...(lan ? [basicSsl()] : [])],
  server: { port: 5173, proxy, watch: { ignored: ['**/server/**'] } },
  preview: { proxy },
  build: { chunkSizeWarningLimit: 2000 },
});
