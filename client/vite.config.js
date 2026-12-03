import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Fail loudly instead of silently moving to 5174 when a second dev server is running.
    strictPort: true,
    proxy: {
      '/api': {
        // 127.0.0.1 avoids Windows resolving "localhost" to ::1 and missing the API.
        target: 'http://127.0.0.1:5000',
        changeOrigin: true,
      },
    },
  },
})
