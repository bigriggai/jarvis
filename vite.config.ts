import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * Extra names the face answers to, e.g. the PC's Tailscale name when JARVIS is
 * opened from a phone (`npm start -- --phone` fills this in). Vite refuses any
 * Host it does not know, which is its DNS-rebinding guard; this keeps that
 * guard and only adds the names you deliberately set.
 */
const extraHosts = (process.env.JARVIS_ALLOWED_HOSTS ?? '')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean)

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // Honour PORT so a second instance can run alongside the first. The bridge
    // only accepts sockets from localhost:5173-5199, so stay inside that range
    // or set JARVIS_ALLOWED_ORIGINS to match.
    port: Number(process.env.PORT) || 5173,
    allowedHosts: extraHosts,
    // From another device the page cannot reach ws://localhost:8787 (that is
    // the device itself), so it talks to the bridge through here, on the
    // page's own https origin. The Host and Origin headers pass through
    // untouched, so the bridge still applies its own checks to them.
    proxy: {
      '/bridge': {
        target: `http://127.0.0.1:${process.env.JARVIS_BRIDGE_PORT || 8787}`,
        ws: true,
        changeOrigin: false,
        rewrite: (path) => {
          const rest = path.replace(/^\/bridge/, '')
          return rest.startsWith('/') ? rest : `/${rest}`
        },
        headers: { 'x-jarvis-prefix': '/bridge' },
      },
    },
  },
  optimizeDeps: {
    // kokoro-js pulls in `phonemizer`, which carries espeak-ng as inline WASM.
    // Vite's dependency pre-bundler rewrites that initialisation and the
    // language table ends up empty — the symptom is
    // `Invalid language identifier: "en". Should be one of: .` at generate()
    // time, long after the model has loaded successfully. Serving these
    // untouched fixes it.
    exclude: ['kokoro-js', 'phonemizer', '@huggingface/transformers'],
  },
})
