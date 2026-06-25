const crypto = require('crypto')
const express = require('express')
const http = require('http')
const cors = require('cors')
const { Server } = require('socket.io')

const PORT = Number(process.env.PORT) || 3001

// Дополнительные разрешённые origin'ы (например, прод-домен фронтенда),
// через запятую: CLIENT_ORIGINS="https://app.example.com,https://www.example.com"
const EXTRA_ORIGINS = (process.env.CLIENT_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)

// По умолчанию разрешаем localhost и приватные LAN-диапазоны (любой scheme/порт) —
// для тестирования с других устройств в Wi-Fi сети по https://<ip>:5173
const ORIGIN_RE =
  /^https?:\/\/(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/

function corsOrigin(origin, callback) {
  // origin отсутствует у запросов не из браузера (например, тесты) — пропускаем
  if (!origin || ORIGIN_RE.test(origin) || EXTRA_ORIGINS.includes(origin)) {
    return callback(null, true)
  }
  callback(new Error(`CORS: origin не разрешён — ${origin}`))
}

const app = express()
app.use(cors({ origin: corsOrigin }))

const server = http.createServer(app)
const io = new Server(server, {
  cors: { origin: corsOrigin },
})

// roomId → { participants: Map(socketId → { id, name }), messages: [] }
const rooms = new Map()

// Серверная валидация имени (defense in depth — тот же набор символов, что на
// клиенте). Отсекает спецсимволы, тримит и ограничивает 30 символами.
function sanitizeName(raw) {
  return String(raw ?? '')
    .replace(/[^А-Яа-яA-Za-z0-9 \-]/g, '')
    .trim()
    .slice(0, 30)
}

io.on('connection', (socket) => {
  socket.on('join-room', ({ roomId, name }) => {
    if (!rooms.has(roomId)) {
      rooms.set(roomId, { participants: new Map(), messages: [] })
    }
    const room = rooms.get(roomId)

    // Атомарная проверка лимита участников
    if (room.participants.size >= 4) {
      socket.emit('room-full')
      return
    }

    // Имя уже валидируется на клиенте; здесь — защита от крафченых запросов.
    // Если после очистки имя пустое, подставляем безопасный дефолт.
    const safeName = sanitizeName(name) || 'Участник'
    room.participants.set(socket.id, {
      id: socket.id,
      name: safeName,
      isMicOn: true,
      isCamOn: true,
    })
    socket.join(roomId)
    socket.roomId = roomId

    socket.emit('room-joined', {
      roomId,
      participants: [...room.participants.values()],
      messages: room.messages,
    })

    socket.to(roomId).emit('user-joined', {
      id: socket.id,
      name: safeName,
      isMicOn: true,
      isCamOn: true,
    })

    const sysMsg = {
      id: crypto.randomUUID(),
      type: 'system',
      text: `${safeName} присоединился`,
      time: Date.now(),
    }
    room.messages.push(sysMsg)
    io.to(roomId).emit('chat-message', sysMsg)
  })

  socket.on('chat-message', ({ text }) => {
    const roomId = socket.roomId
    if (!roomId) return
    const room = rooms.get(roomId)
    if (!room) return
    const participant = room.participants.get(socket.id)
    if (!participant) return

    text = text?.trim()
    if (!text || text.length > 500) return

    const msg = {
      id: crypto.randomUUID(),
      type: 'user',
      senderId: socket.id,
      senderName: participant.name,
      text: text.trim(),
      time: Date.now(),
    }
    room.messages.push(msg)
    io.to(roomId).emit('chat-message', msg)
  })

  // ── WebRTC сигналинг: релей offer/answer/ice между пирами ──
  socket.on('webrtc-offer', ({ targetId, sdp }) => {
    io.to(targetId).emit('webrtc-offer', { fromId: socket.id, sdp })
  })

  socket.on('webrtc-answer', ({ targetId, sdp }) => {
    io.to(targetId).emit('webrtc-answer', { fromId: socket.id, sdp })
  })

  socket.on('webrtc-ice-candidate', ({ targetId, candidate }) => {
    io.to(targetId).emit('webrtc-ice-candidate', { fromId: socket.id, candidate })
  })

  // Состояние микрофона/камеры — хранить и транслировать остальным в комнате
  socket.on('media-state', ({ isMicOn, isCamOn }) => {
    const roomId = socket.roomId
    if (!roomId) return
    const room = rooms.get(roomId)
    if (!room) return
    const participant = room.participants.get(socket.id)
    if (!participant) return

    participant.isMicOn = !!isMicOn
    participant.isCamOn = !!isCamOn
    socket.to(roomId).emit('media-state', {
      id: socket.id,
      isMicOn: participant.isMicOn,
      isCamOn: participant.isCamOn,
    })
  })

  socket.on('disconnect', () => {
    const roomId = socket.roomId
    if (!roomId) return
    const room = rooms.get(roomId)
    if (!room) return
    const participant = room.participants.get(socket.id)
    if (!participant) return

    const name = participant.name
    room.participants.delete(socket.id)

    if (room.participants.size === 0) {
      rooms.delete(roomId)
      return
    }

    socket.to(roomId).emit('user-left', { id: socket.id, name })

    const sysMsg = {
      id: crypto.randomUUID(),
      type: 'system',
      text: `${name} покинул комнату`,
      time: Date.now(),
    }
    room.messages.push(sysMsg)
    io.to(roomId).emit('chat-message', sysMsg)
  })
})

server.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`)
})
