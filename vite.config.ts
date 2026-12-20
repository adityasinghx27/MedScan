import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(() => {
    return {
      esbuild: { drop: ['console', 'debugger'] as ('console' | 'debugger')[] },
      server: {
        port: 3000,
        host: '0.0.0.0',
      },
      plugins: [react(), tailwindcss()],
      build: { sourcemap: false, rollupOptions: { output: { manualChunks: {
        react: ['react', 'react-dom'],
        firebase: ['firebase/app', 'firebase/auth', 'firebase/firestore'],
      } } } },
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      }
    };
});
