import { useEffect, useRef, useState } from 'react'
import socket from '../socket'
import type { ChatMessage, Participant } from '../types'
import { useWebRTC } from '../hooks/useWebRTC'
import { VideoGrid } from './VideoGrid'
import {
  MicIcon,
  MicOffIcon,
  VideoIcon,
  VideoOffIcon,
  CopyIcon,
  CheckIcon,
  LeaveIcon,
  SendIcon,
  UsersIcon,
} from './Icons'

interface RoomProps {
  roomId: string
  myName: string
  myId: string
  participants: Participant[]
  messages: ChatMessage[]
}

function formatTime(time: number): string {
  return new Date(time).toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
  })
}

function initial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || '?'
}

function Room({ myName, myId, participants, messages }: RoomProps) {
  const [text, setText] = useState('')
  const [copied, setCopied] = useState(false)
  const bottomRef = useRef<HTMLDivElement>(null)

  const {
    localStream,
    remoteStreams,
    isMicOn,
    isCamOn,
    mediaError,
    toggleMic,
    toggleCam,
  } = useWebRTC({ socket, participants, myId })

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  const send = () => {
    const trimmed = text.trim()
    if (!trimmed) return
    socket.emit('chat-message', { text: trimmed })
    setText('')
  }

  const copyLink = () => {
    navigator.clipboard.writeText(window.location.href)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const leave = () => {
    socket.disconnect()
    window.location.href = '/'
  }

  return (
    <div className="room">
      {/* Левая панель — участники */}
      <aside className="participants panel">
        <h2 className="panel-title">
          <UsersIcon size={16} />
          Участники ({participants.length}/4)
        </h2>
        <ul>
          {participants.map((p) => (
            <li key={p.id}>
              <span className="p-avatar">{initial(p.name)}</span>
              <span>{p.name}</span>
              {p.id === myId && <span className="p-you">вы</span>}
            </li>
          ))}
        </ul>
      </aside>

      {/* Центр — видео и управление */}
      <main className="center">
        {mediaError && <div className="media-error">{mediaError}</div>}
        <VideoGrid
          localStream={localStream}
          remoteStreams={remoteStreams}
          participants={participants}
          myName={myName}
          myId={myId}
          isMicOn={isMicOn}
          isCamOn={isCamOn}
        />
        <div className="center-actions panel">
          <button
            className={`btn btn-icon ${isMicOn ? 'btn-active' : ''}`}
            onClick={toggleMic}
            title={isMicOn ? 'Выключить микрофон' : 'Включить микрофон'}
          >
            {isMicOn ? <MicIcon /> : <MicOffIcon />}
          </button>
          <button
            className={`btn btn-icon ${isCamOn ? 'btn-active' : ''}`}
            onClick={toggleCam}
            title={isCamOn ? 'Выключить камеру' : 'Включить камеру'}
          >
            {isCamOn ? <VideoIcon /> : <VideoOffIcon />}
          </button>
          <span className="actions-spacer" />
          <button className="btn" onClick={copyLink}>
            {copied ? <CheckIcon size={18} /> : <CopyIcon size={18} />}
            {copied ? 'Скопировано' : 'Ссылка'}
          </button>
          <button className="btn btn-danger" onClick={leave}>
            <LeaveIcon size={18} />
            Выйти
          </button>
        </div>
      </main>

      {/* Правая панель — чат */}
      <aside className="chat panel">
        <div className="chat-header">
          <h2 className="panel-title" style={{ margin: 0 }}>
            Чат
          </h2>
        </div>
        <div className="messages">
          {messages.map((msg) => {
            if (msg.type === 'system') {
              return (
                <div key={msg.id} className="msg-system">
                  {msg.text}
                </div>
              )
            }
            const mine = msg.senderId === myId
            return (
              <div
                key={msg.id}
                className={`msg-user ${mine ? 'mine' : 'theirs'}`}
              >
                {!mine && <div className="msg-name">{msg.senderName}</div>}
                <div className="msg-bubble">{msg.text}</div>
                <div className="msg-time">{formatTime(msg.time)}</div>
              </div>
            )
          })}
          <div ref={bottomRef} />
        </div>

        <div className="chat-form">
          <input
            className="text-input"
            type="text"
            placeholder="Сообщение..."
            value={text}
            maxLength={500}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                send()
              }
            }}
          />
          <button
            className="btn btn-primary"
            onClick={send}
            title="Отправить"
            aria-label="Отправить"
          >
            <SendIcon size={18} />
          </button>
        </div>
      </aside>
    </div>
  )
}

export default Room
