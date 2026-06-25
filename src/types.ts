export interface Participant {
  id: string
  name: string
  isMicOn?: boolean
  isCamOn?: boolean
}

export interface ChatMessage {
  id: string
  type: 'user' | 'system'
  senderId?: string
  senderName?: string
  text: string
  time: number
}
