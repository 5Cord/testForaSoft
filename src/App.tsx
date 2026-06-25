import { useEffect, useState } from 'react'
import { nanoid } from 'nanoid'
import socket from './socket'
import Room from './components/Room'
import type { ChatMessage, Participant } from './types'
import { AlertIcon, BanIcon, VideoChatIcon } from './components/Icons'
import './App.css'

const NAME_RE = /^[А-Яа-яA-Za-z0-9 \-]+$/

function validateName(raw: string): string | null {
  const name = raw.trim()
  if (!name) return null
  if (name.length > 30) return null
  if (!NAME_RE.test(name)) return null
  return name
}

type Screen = 'start' | 'join' | 'room'

function App() {
  const [screen, setScreen] = useState<Screen>('start')
  const [roomId, setRoomId] = useState('')
  const [myName, setMyName] = useState('')
  const [myId, setMyId] = useState('')
  const [participants, setParticipants] = useState<Participant[]>([])
  const [messages, setMessages] = useState<ChatMessage[]>([])

  const [nameInput, setNameInput] = useState('')
  const [error, setError] = useState('')
  const [isFull, setIsFull] = useState(false)
  const [serverError, setServerError] = useState(false)

  // Проверка поддержки WebRTC (синхронно, один раз) — браузерный API стабилен
  const [noWebRTC] = useState(() => !window.RTCPeerConnection)

  // Разбор URL вида /room/abc123 при первом монтировании
  useEffect(() => {
    const path = window.location.pathname
    if (path.startsWith('/room/')) {
      const id = path.split('/')[2]
      if (id) {
        setRoomId(id)
        setScreen('join')
      }
    }
  }, [])

  // Подписки на события сокета
  useEffect(() => {
    const onRoomJoined = (data: {
      roomId: string
      participants: Participant[]
      messages: ChatMessage[]
    }) => {
      setMyId(socket.id ?? '')
      setParticipants(data.participants)
      setMessages(data.messages)
      setScreen('room')
    }
    const onRoomFull = () => {
      setIsFull(true)
    }
    const onUserJoined = (p: Participant) => {
      setParticipants((prev) => [...prev, p])
    }
    const onUserLeft = ({ id }: { id: string }) => {
      setParticipants((prev) => prev.filter((p) => p.id !== id))
    }
    const onChatMessage = (msg: ChatMessage) => {
      setMessages((prev) => [...prev, msg])
    }
    const onMediaState = ({
      id,
      isMicOn,
      isCamOn,
    }: {
      id: string
      isMicOn: boolean
      isCamOn: boolean
    }) => {
      setParticipants((prev) =>
        prev.map((p) => (p.id === id ? { ...p, isMicOn, isCamOn } : p))
      )
    }

    // Состояние соединения с сервером
    const onConnect = () => setServerError(false)
    const onConnectError = () => setServerError(true)
    const onDisconnect = (reason: string) => {
      // 'io client disconnect' — наш собственный socket.disconnect() (кнопка «Выйти»)
      if (reason !== 'io client disconnect') setServerError(true)
    }

    socket.on('room-joined', onRoomJoined)
    socket.on('room-full', onRoomFull)
    socket.on('user-joined', onUserJoined)
    socket.on('user-left', onUserLeft)
    socket.on('chat-message', onChatMessage)
    socket.on('media-state', onMediaState)
    socket.on('connect', onConnect)
    socket.on('connect_error', onConnectError)
    socket.on('disconnect', onDisconnect)

    return () => {
      socket.off('room-joined', onRoomJoined)
      socket.off('room-full', onRoomFull)
      socket.off('user-joined', onUserJoined)
      socket.off('user-left', onUserLeft)
      socket.off('chat-message', onChatMessage)
      socket.off('media-state', onMediaState)
      socket.off('connect', onConnect)
      socket.off('connect_error', onConnectError)
      socket.off('disconnect', onDisconnect)
    }
  }, [])

  const handleCreate = () => {
    const name = validateName(nameInput)
    if (!name) {
      setError('Имя: 1–30 символов, только буквы, цифры, пробел и дефис')
      return
    }
    const id = nanoid(8)
    window.history.pushState(null, '', `/room/${id}`)
    setRoomId(id)
    setMyName(name)
    socket.emit('join-room', { roomId: id, name })
  }

  const handleJoin = () => {
    const name = validateName(nameInput)
    if (!name) {
      setError('Имя: 1–30 символов, только буквы, цифры, пробел и дефис')
      return
    }
    setMyName(name)
    socket.emit('join-room', { roomId, name })
  }

  // 3. Браузер не поддерживает WebRTC — заглушка вместо всего приложения
  if (noWebRTC) {
    return (
      <div className="start-wrap">
        <div className="card">
          <div className="card-icon danger">
            <AlertIcon size={32} />
          </div>
          <h1>WebRTC не поддерживается</h1>
          <p className="subtitle">
            Используйте Chrome, Firefox или Edge версии 100+
          </p>
        </div>
      </div>
    )
  }

  // 1. Комната заполнена
  if (isFull) {
    return (
      <div className="start-wrap">
        <div className="card">
          <div className="card-icon danger">
            <BanIcon size={32} />
          </div>
          <h1>Комната заполнена</h1>
          <p className="subtitle">В комнате уже 4 участника</p>
          <button
            className="btn btn-primary"
            onClick={() => window.location.reload()}
          >
            Попробовать снова
          </button>
        </div>
      </div>
    )
  }

  if (screen === 'room') {
    return (
      <>
        {serverError && (
          <div
            style={{
              position: 'fixed',
              top: 0,
              left: 0,
              width: '100%',
              padding: '8px 16px',
              background: '#c0392b',
              color: '#fff',
              textAlign: 'center',
              fontSize: 14,
              zIndex: 1000,
            }}
          >
            Соединение потеряно. Обновите страницу.
          </div>
        )}
        <Room
          roomId={roomId}
          myName={myName}
          myId={myId}
          participants={participants}
          messages={messages}
        />
      </>
    )
  }

  const isJoin = screen === 'join'

  return (
    <div className="start-wrap">
      <div className="card">
        <div className="card-icon">
          <VideoChatIcon size={32} />
        </div>
        <h1>{isJoin ? 'Войти в комнату' : 'Видеочат'}</h1>
        <p className="subtitle">
          {isJoin
            ? 'Введите имя, чтобы присоединиться к звонку'
            : 'Создайте комнату и пригласите участников по ссылке'}
        </p>
        {serverError && (
          <div className="banner-inline">
            Не удаётся подключиться к серверу. Проверьте соединение.
          </div>
        )}
        <input
          className="text-input"
          type="text"
          placeholder="Ваше имя"
          value={nameInput}
          maxLength={30}
          onInput={(e) => {
            const t = e.currentTarget
            t.value = t.value.replace(/[^А-Яа-яA-Za-z0-9 \-]/g, '')
          }}
          onChange={(e) => {
            setNameInput(e.target.value)
            if (error) setError('')
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              isJoin ? handleJoin() : handleCreate()
            }
          }}
        />
        {error && <p className="error">{error}</p>}
        <button
          className="btn btn-primary"
          onClick={isJoin ? handleJoin : handleCreate}
        >
          {isJoin ? 'Войти' : 'Создать комнату'}
        </button>
      </div>
    </div>
  )
}

export default App
