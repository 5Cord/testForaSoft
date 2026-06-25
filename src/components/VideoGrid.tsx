import { useRef, useEffect, useState, useCallback } from 'react'
import type { Participant } from '../types'
import { UserIcon, MicOffIcon, PlayIcon } from './Icons'

interface TileProps {
  stream: MediaStream | null
  name: string
  isMicOn: boolean
  isCamOn: boolean
  isLocal: boolean
  onPlayFailed: () => void
}

function VideoTile({
  stream,
  name,
  isMicOn,
  isCamOn,
  isLocal,
  onPlayFailed,
}: TileProps) {
  const videoRef = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    if (!videoRef.current) return
    videoRef.current.srcObject = stream
    if (stream) {
      videoRef.current.play().catch(() => onPlayFailed())
    }
  }, [stream, onPlayFailed])

  const showVideo = stream && isCamOn

  return (
    <div
      style={{
        position: 'relative',
        background: '#101019',
        border: '1px solid var(--border)',
        borderRadius: 'var(--radius)',
        overflow: 'hidden',
        aspectRatio: '16/9',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {/* video всегда смонтирован, чтобы srcObject не терялся при выкл/вкл камеры */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={isLocal}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          transform: isLocal ? 'scaleX(-1)' : 'none',
          display: showVideo ? 'block' : 'none',
        }}
      />
      {!showVideo && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 10,
            color: 'var(--text-faint)',
          }}
        >
          <div
            style={{
              width: 64,
              height: 64,
              borderRadius: '50%',
              background: 'var(--bg-elev-2)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--text-dim)',
            }}
          >
            <UserIcon size={32} />
          </div>
          <span style={{ fontSize: 13 }}>{name}</span>
        </div>
      )}

      {/* Подпись имени */}
      <div
        style={{
          position: 'absolute',
          left: 10,
          bottom: 10,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '4px 10px',
          background: 'rgba(8, 8, 16, 0.7)',
          backdropFilter: 'blur(6px)',
          borderRadius: 999,
          fontSize: 12,
          fontWeight: 500,
          color: '#fff',
        }}
      >
        {!isMicOn && <MicOffIcon size={13} />}
        <span>
          {name}
          {isLocal ? ' (вы)' : ''}
        </span>
      </div>
    </div>
  )
}

interface Props {
  localStream: MediaStream | null
  remoteStreams: Map<string, MediaStream>
  participants: Participant[]
  myName: string
  myId: string
  isMicOn: boolean
  isCamOn: boolean
}

export function VideoGrid({
  localStream,
  remoteStreams,
  participants,
  myName,
  isMicOn,
  isCamOn,
}: Props) {
  const [needsPlay, setNeedsPlay] = useState(false)
  const onPlayFailed = useCallback(() => setNeedsPlay(true), [])

  const total = 1 + remoteStreams.size
  const cols = total <= 1 ? 1 : 2

  return (
    <div style={{ position: 'relative', flex: 1, minHeight: 0 }}>
      {needsPlay && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(8, 8, 16, 0.6)',
            backdropFilter: 'blur(2px)',
            zIndex: 10,
            borderRadius: 'var(--radius)',
          }}
        >
          <button
            className="btn btn-primary"
            onClick={() => {
              document
                .querySelectorAll('video')
                .forEach((v) => v.play().catch(() => {}))
              setNeedsPlay(false)
            }}
            style={{ padding: '12px 24px', fontSize: 15 }}
          >
            <PlayIcon size={18} />
            Включить звук и видео
          </button>
        </div>
      )}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: `repeat(${cols}, 1fr)`,
          gap: 12,
          width: '100%',
          height: '100%',
          alignContent: 'center',
        }}
      >
        <VideoTile
          stream={localStream}
          name={myName}
          isMicOn={isMicOn}
          isCamOn={isCamOn}
          isLocal={true}
          onPlayFailed={onPlayFailed}
        />
        {[...remoteStreams.entries()].map(([peerId, stream]) => {
          const p = participants.find((x) => x.id === peerId)
          return (
            <VideoTile
              key={peerId}
              stream={stream}
              name={p?.name ?? 'Участник'}
              isMicOn={p?.isMicOn ?? true}
              isCamOn={p?.isCamOn ?? true}
              isLocal={false}
              onPlayFailed={onPlayFailed}
            />
          )
        })}
      </div>
    </div>
  )
}
