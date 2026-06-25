import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import basicSsl from '@vitejs/plugin-basic-ssl'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  // Куда dev-сервер проксирует сигналинг (Socket.io). По умолчанию — локальный сервер.
  const proxyTarget = env.SERVER_PROXY_TARGET || 'http://localhost:3001'

  return {
    plugins: [react(), basicSsl()],
    server: {
      // Слушать на всех интерфейсах, чтобы заходить с других устройств в Wi-Fi сети
      host: true,
      proxy: {
        '/socket.io': {
          target: proxyTarget,
          ws: true,
        },
      },
    },
  }
})
