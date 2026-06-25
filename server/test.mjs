import { io } from 'socket.io-client'

const BASE = 'http://localhost:3001'
let passed = 0
let failed = 0

function assert(label, condition) {
  if (condition) {
    console.log(`  ✅ ${label}`)
    passed++
  } else {
    console.log(`  ❌ ${label}`)
    failed++
  }
}

const s1 = io(BASE, { transports: ['websocket'] })
const s2 = io(BASE, { transports: ['websocket'] })
const s3 = io(BASE, { transports: ['websocket'] })
const s4 = io(BASE, { transports: ['websocket'] })
const s5 = io(BASE, { transports: ['websocket'] })

let step = 0

console.log('\n📡 Тест сервера\n')

s1.on('connect', () => {
  if (++step === 5) run()
})
s2.on('connect', () => { if (++step === 5) run() })
s3.on('connect', () => { if (++step === 5) run() })
s4.on('connect', () => { if (++step === 5) run() })
s5.on('connect', () => { if (++step === 5) run() })

async function run() {
  console.log('1. Вход участников и чат')

  await new Promise(resolve => {
    s1.emit('join-room', { roomId: 'room1', name: 'Алиса' })
    s1.on('room-joined', (data) => {
      assert('Алиса получила room-joined', true)
      assert('participants содержит 1 человека', data.participants.length === 1)
      assert('messages пустой при создании комнаты', data.messages.length === 0)
      resolve()
    })
  })

  await new Promise(resolve => {
    s2.emit('join-room', { roomId: 'room1', name: 'Боб' })
    let gotJoined = false
    s1.on('user-joined', (user) => {
      assert('Алиса получила user-joined от Боба', user.name === 'Боб')
      gotJoined = true
    })
    s2.on('room-joined', (data) => {
      assert('Боб получил room-joined', true)
      assert('participants содержит 2 человек', data.participants.length === 2)
      resolve()
    })
  })

  await new Promise(resolve => {
    s1.emit('chat-message', { text: 'Привет!' })
    let count = 0
    const check = (msg) => {
      assert('Сообщение имеет тип user', msg.type === 'user')
      assert('Текст сохранён', msg.text === 'Привет!')
      assert('Имя отправителя верное', msg.senderName === 'Алиса')
      if (++count === 2) resolve()
    }
    s1.on('chat-message', (msg) => { if (msg.type === 'user') check(msg) })
    s2.on('chat-message', (msg) => { if (msg.type === 'user') check(msg) })
  })

  console.log('\n2. Пустое сообщение не отправляется')
  await new Promise(resolve => {
    let received = false
    s2.on('chat-message', (msg) => {
      if (msg.type === 'user' && msg.text === '') received = true
    })
    s1.emit('chat-message', { text: '   ' })
    setTimeout(() => {
      assert('Пустое сообщение не доставлено', !received)
      resolve()
    }, 300)
  })

  console.log('\n3. Лимит 4 участника')
  await new Promise(resolve => {
    s3.emit('join-room', { roomId: 'room1', name: 'Вера' })
    s3.on('room-joined', () => {
      s4.emit('join-room', { roomId: 'room1', name: 'Гена' })
      s4.on('room-joined', () => {
        assert('4-й участник вошёл', true)
        s5.emit('join-room', { roomId: 'room1', name: 'Дима' })
        s5.on('room-full', () => {
          assert('5-й получил room-full', true)
          resolve()
        })
        setTimeout(() => {
          assert('5-й получил room-full', false)
          resolve()
        }, 1000)
      })
    })
  })

  console.log('\n4. Выход участника')
  await new Promise(resolve => {
    s2.on('user-left', (data) => {
      assert('Остальные получили user-left', data.name === 'Алиса')
      resolve()
    })
    s1.disconnect()
    setTimeout(resolve, 1000)
  })

  console.log(`\n─────────────────────────`)
  console.log(`Итого: ✅ ${passed} прошло, ❌ ${failed} провалено`)
  console.log(`─────────────────────────\n`)

  s2.disconnect(); s3.disconnect(); s4.disconnect(); s5.disconnect()
  process.exit(failed > 0 ? 1 : 0)
}
