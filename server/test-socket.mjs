import { io } from 'socket.io-client'

const s1 = io('http://localhost:3001')
const s2 = io('http://localhost:3001')

s1.on('connect', () => {
  s1.emit('join-room', { roomId: 'test', name: 'Алиса' })
})

s1.on('room-joined', (data) => {
  console.log('Алиса вошла, участников:', data.participants.length)
  s2.emit('join-room', { roomId: 'test', name: 'Боб' })
})

s2.on('room-joined', (data) => {
  console.log('Боб вошёл, участников:', data.participants.length)
  s1.emit('chat-message', { text: 'Привет!' })
})

s2.on('chat-message', (msg) => {
  console.log('Боб получил сообщение:', msg.text, 'от', msg.senderName)
  setTimeout(() => { s1.disconnect(); s2.disconnect(); process.exit(0) }, 500)
})

s1.on('user-joined', (user) => console.log('Алиса видит нового участника:', user.name))