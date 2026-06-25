import { useEffect, useRef, useState } from 'react'
import type { Socket } from 'socket.io-client'
import type { Participant } from '../types'

// STUN-серверы из env (через запятую), по умолчанию — публичный Google STUN
const STUN_URLS = String(
  import.meta.env.VITE_STUN_URLS ?? 'stun:stun.l.google.com:19302'
)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)

const ICE_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: STUN_URLS }],
}

interface Props {
  socket: Socket
  participants: Participant[]
  myId: string
}

export function useWebRTC({ socket, participants, myId }: Props) {
  const [localStream, setLocalStream] = useState<MediaStream | null>(null)
  const [remoteStreams, setRemoteStreams] = useState<Map<string, MediaStream>>(
    new Map()
  )
  const [isMicOn, setIsMicOn] = useState(true)
  const [isCamOn, setIsCamOn] = useState(true)
  const [mediaError, setMediaError] = useState<string | null>(null)

  const pcsRef = useRef<Map<string, RTCPeerConnection>>(new Map())
  const localStreamRef = useRef<MediaStream | null>(null)
  // Perfect negotiation: защита от glare (встречных offer)
  const makingOfferRef = useRef<Map<string, boolean>>(new Map())
  const ignoreOfferRef = useRef<Map<string, boolean>>(new Map())

  // Проверка поддержки WebRTC
  useEffect(() => {
    if (!window.RTCPeerConnection) {
      setMediaError(
        'Ваш браузер не поддерживает WebRTC. Используйте Chrome, Firefox или Edge.'
      )
    }
  }, [])

  async function startLocalStream(): Promise<MediaStream | null> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true,
      })
      localStreamRef.current = stream
      setLocalStream(stream)
      return stream
    } catch {
      // Пробуем только аудио
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: false,
          audio: true,
        })
        localStreamRef.current = stream
        setLocalStream(stream)
        setIsCamOn(false)
        return stream
      } catch {
        setMediaError(
          'Доступ к камере и микрофону запрещён. Вы в комнате, но без видео и звука.'
        )
        setIsMicOn(false)
        setIsCamOn(false)
        return null
      }
    }
  }

  function createPC(
    peerId: string,
    stream: MediaStream | null
  ): RTCPeerConnection {
    const pc = new RTCPeerConnection(ICE_CONFIG)
    pcsRef.current.set(peerId, pc)

    // Добавить локальные треки
    if (stream) {
      stream.getTracks().forEach((track) => pc.addTrack(track, stream))
    }

    // onnegotiationneeded — браузер сам создаёт offer при изменении треков
    pc.onnegotiationneeded = async () => {
      try {
        makingOfferRef.current.set(peerId, true)
        await pc.setLocalDescription() // браузер сам создаёт offer
        socket.emit('webrtc-offer', { targetId: peerId, sdp: pc.localDescription })
      } catch (e) {
        console.error('onnegotiationneeded error', e)
      } finally {
        makingOfferRef.current.set(peerId, false)
      }
    }

    // Отправить ICE-кандидаты
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) {
        socket.emit('webrtc-ice-candidate', { targetId: peerId, candidate })
      }
    }

    // Получить удалённый поток
    pc.ontrack = ({ streams }) => {
      if (streams[0]) {
        setRemoteStreams((prev) => new Map(prev).set(peerId, streams[0]))
      }
    }

    // ICE failed — удалить соединение
    pc.oniceconnectionstatechange = () => {
      if (
        pc.iceConnectionState === 'failed' ||
        pc.iceConnectionState === 'closed'
      ) {
        pc.close()
        pcsRef.current.delete(peerId)
        setRemoteStreams((prev) => {
          const next = new Map(prev)
          next.delete(peerId)
          return next
        })
      }
    }

    return pc
  }

  // Инициализация: запустить поток и создать offer для всех существующих участников
  useEffect(() => {
    let cancelled = false

    async function init() {
      const stream = await startLocalStream()
      if (cancelled) return

      // Сообщить остальным своё начальное состояние (важно, если доступ к
      // камере/микрофону не был получен — иначе у других будет показано «вкл»)
      const micOn = !!stream?.getAudioTracks()[0]?.enabled
      const camOn = (stream?.getVideoTracks().length ?? 0) > 0
      socket.emit('media-state', { isMicOn: micOn, isCamOn: camOn })

      // Создать PC для каждого уже присутствующего участника (кроме себя).
      // addTrack внутри createPC сам запустит onnegotiationneeded → offer.
      for (const p of participants) {
        if (p.id === myId) continue
        createPC(p.id, stream)
      }
    }

    init()

    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Socket-события WebRTC
  useEffect(() => {
    async function onOffer({
      fromId,
      sdp,
    }: {
      fromId: string
      sdp: RTCSessionDescriptionInit
    }) {
      const stream = localStreamRef.current
      let pc = pcsRef.current.get(fromId)
      if (!pc) pc = createPC(fromId, stream)

      // Мы polite, если наш socket.id < fromId (лексикографически)
      const polite = (socket.id ?? '') < fromId

      const offerCollision =
        sdp.type === 'offer' &&
        (makingOfferRef.current.get(fromId) || pc.signalingState !== 'stable')

      ignoreOfferRef.current.set(fromId, !polite && offerCollision)
      if (ignoreOfferRef.current.get(fromId)) return

      await pc.setRemoteDescription(sdp)

      if (sdp.type === 'offer') {
        await pc.setLocalDescription() // браузер создаёт answer
        socket.emit('webrtc-answer', { targetId: fromId, sdp: pc.localDescription })
      }
    }

    async function onAnswer({
      fromId,
      sdp,
    }: {
      fromId: string
      sdp: RTCSessionDescriptionInit
    }) {
      const pc = pcsRef.current.get(fromId)
      if (pc) await pc.setRemoteDescription(sdp)
    }

    async function onIce({
      fromId,
      candidate,
    }: {
      fromId: string
      candidate: RTCIceCandidateInit
    }) {
      const pc = pcsRef.current.get(fromId)
      if (pc) {
        try {
          await pc.addIceCandidate(candidate)
        } catch {
          // кандидат может прийти раньше remoteDescription — игнорируем
        }
      }
    }

    function onUserLeft({ id }: { id: string }) {
      const pc = pcsRef.current.get(id)
      if (pc) {
        pc.close()
        pcsRef.current.delete(id)
      }
      setRemoteStreams((prev) => {
        const next = new Map(prev)
        next.delete(id)
        return next
      })
    }

    socket.on('webrtc-offer', onOffer)
    socket.on('webrtc-answer', onAnswer)
    socket.on('webrtc-ice-candidate', onIce)
    socket.on('user-left', onUserLeft)

    return () => {
      socket.off('webrtc-offer', onOffer)
      socket.off('webrtc-answer', onAnswer)
      socket.off('webrtc-ice-candidate', onIce)
      socket.off('user-left', onUserLeft)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [socket])

  // Очистка при размонтировании
  useEffect(() => {
    const pcs = pcsRef.current
    return () => {
      localStreamRef.current?.getTracks().forEach((t) => t.stop())
      pcs.forEach((pc) => pc.close())
    }
  }, [])

  async function toggleMic() {
    const stream = localStreamRef.current
    if (!stream) return
    const track = stream.getAudioTracks()[0]
    if (track) {
      track.enabled = !track.enabled
      setIsMicOn(track.enabled)
      socket.emit('media-state', { isMicOn: track.enabled, isCamOn })
    }
  }

  async function toggleCam() {
    const stream = localStreamRef.current
    if (isCamOn) {
      // Выключить: остановить трек, заменить на null во всех PC
      stream?.getVideoTracks().forEach((t) => t.stop())
      pcsRef.current.forEach((pc) => {
        const sender = pc.getSenders().find((s) => s.track?.kind === 'video')
        if (sender) sender.replaceTrack(null)
      })
      setIsCamOn(false)
      socket.emit('media-state', { isMicOn, isCamOn: false })
    } else {
      // Включить: получить новый видеопоток
      try {
        const newStream = await navigator.mediaDevices.getUserMedia({
          video: true,
        })
        const newTrack = newStream.getVideoTracks()[0]
        // Влить новый видеотрек в localStream. Источник истины — localStreamRef,
        // а НЕ устаревший state: иначе на 2-м цикле вкл/выкл берётся
        // остановленный трек прошлого включения и self-view чернеет.
        const base = localStreamRef.current
        if (base) {
          base.getVideoTracks().forEach((t) => {
            base.removeTrack(t)
            t.stop()
          })
          base.addTrack(newTrack)
        } else {
          localStreamRef.current = newStream
        }
        // Заменить трек во всех PC (renegotiation для replaceTrack не нужна).
        pcsRef.current.forEach((pc) => {
          const sender = pc
            .getSenders()
            .find((s) => s.track?.kind === 'video' || s.track === null)
          if (sender) sender.replaceTrack(newTrack)
        })
        setIsCamOn(true)
        socket.emit('media-state', { isMicOn, isCamOn: true })
        // Перерисовать self-view: новый MediaStream из АКТУАЛЬНОГО ref.
        const current = localStreamRef.current
        if (current) setLocalStream(new MediaStream(current.getTracks()))
      } catch {
        setMediaError('Не удалось включить камеру.')
      }
    }
  }

  return {
    localStream,
    remoteStreams,
    isMicOn,
    isCamOn,
    mediaError,
    toggleMic,
    toggleCam,
  }
}
