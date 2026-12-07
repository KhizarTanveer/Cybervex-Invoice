import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Relative base so the built app works from any folder or sub-path.
  base: './',
  // In development the API server (npm run dev:server) runs on port 5181.
  server: { port: 5180, proxy: { '/api': 'http://127.0.0.1:5181' } },
  build: {
    chunkSizeWarningLimit: 2000,
  },
});
