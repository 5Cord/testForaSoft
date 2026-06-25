# Technical Design Document — `video-chat-room` (v2)

| | |
|---|---|
| **Feature name** | video-chat-room |
| **Version** | v2 (доработка v1 по решениям продуктовой команды) |
| **Status** | Implemented (текущий код) + согласованный план prod |
| **Stack** | React 19 + TypeScript (Vite 8), Node.js + Express 4 + Socket.io 4, WebRTC mesh |
| **Persistence** | None (in-memory `Map` on server) — подтверждено |
| **Auth** | None — доступ по секрету `roomId` (подтверждено) |
| **Max participants** | 4 per room — подтверждено (один инстанс, без SFU) |
| **ICE** | STUN + **TURN** (coturn) в prod — согласовано в v2 |

> **Изменения относительно v1** (по ответам продуктовой команды):
> 1. **TURN** переведён из «не-целей» в согласованное prod-требование (§1, §3, §10, §12, §13).
> 2. **Приватность** — оставляем доступ только по `roomId`; риск «security by obscurity» принят (§10, §13, §14).
> 3. **Масштаб** — фиксируем «до 4 участников, один инстанс»: SFU и Redis-adapter исключены из плана (§9, §13, §14).
> 4. **Чат** — история остаётся в памяти без лимита; риск роста памяти принят как осознанный (§5, §9, §13, §14).
> Правило `prd-design.mdc` найдено (корень репозитория) — структура и путь сохранения соответствуют ему.

---

## 1. Overview / Контекст

`video-chat-room` — веб-приложение для групповых видеозвонков на 2–4 человека с текстовым чатом. Пользователь создаёт комнату, получает шаренную ссылку (`/room/:id`), остальные присоединяются по ней. Видео и аудио передаются напрямую между браузерами (P2P mesh через WebRTC); сервер выступает как **сигналинг-релей** и хранилище эфемерного состояния комнаты.

**Цели:**
- Мгновенный запуск звонка без регистрации и без БД.
- Низкая задержка медиа за счёт P2P (mesh).
- Текстовый чат с историей в рамках жизни комнаты.
- Индикация состояния микрофона/камеры у всех участников.
- **Надёжная установка соединения за NAT** (через TURN в prod) — добавлено в v2.

**Не-цели (явно вне рамок, подтверждено в v2):**
- Аутентификация/авторизация поверх секрета `roomId`.
- >4 участников / SFU-медиасервер.
- Мультиинстанс-масштабирование (Redis-adapter, sticky sessions).
- Постоянное хранение истории/записи звонка, мобильные нативные клиенты.

---

## 2. Current Architecture & Codebase Summary

Монорепозиторий: клиент (Vite) в корне, сервер — в `server/`.

```
ForaSoft/
├── server/
│   └── index.js              # Express + Socket.io, комнаты в памяти, сигналинг-релей
├── src/
│   ├── main.tsx              # bootstrap React
│   ├── App.tsx               # экраны (start/join/room), socket-листенеры, роутинг по URL
│   ├── socket.ts             # singleton socket.io-client (io())
│   ├── types.ts              # Participant, ChatMessage
│   ├── hooks/
│   │   └── useWebRTC.ts      # WebRTC mesh + perfect negotiation + media toggles
│   └── components/
│       ├── Room.tsx          # layout комнаты: участники | видео | чат
│       └── VideoGrid.tsx     # сетка видеоплиток + autoplay fallback
├── vite.config.ts            # proxy /socket.io → :3001, host, basic-ssl (HTTPS)
└── package.json              # scripts: dev:client (vite), dev:server
```

### Сводка просмотренных файлов

| Путь | Класс / функция / экспорт | Назначение |
|---|---|---|
| `server/index.js` | `io.on('connection')`, хендлеры `join-room` / `chat-message` / `media-state` / `webrtc-*` / `disconnect`, `corsOrigin`, `rooms: Map` | Socket.io-хаб: комнаты в памяти, релей сигналинга, бродкаст чата и media-state, CORS для LAN |
| `src/main.tsx` | `createRoot(...).render(<App/>)` | Точка входа React (StrictMode) |
| `src/socket.ts` | `socket = io()` (default export) | Singleton socket.io-client; относительный URL → Vite proxy → :3001 |
| `src/types.ts` | `Participant`, `ChatMessage` | Общие типы клиента (зеркалят серверную модель) |
| `src/App.tsx` | `App`, `validateName`, `Screen` | Экраны `start/join/room`, парсинг `/room/:id`, агрегатор `participants`/`messages`, edge-кейсы (room-full, потеря связи, нет WebRTC) |
| `src/hooks/useWebRTC.ts` | `useWebRTC`, `createPC`, `startLocalStream`, `toggleMic`, `toggleCam`, `onOffer/onAnswer/onIce/onUserLeft` | WebRTC mesh, perfect negotiation, захват/переключение медиа, очистка ресурсов |
| `src/components/Room.tsx` | `Room`, `formatTime` | Layout комнаты (участники \| видео \| чат), отправка сообщений, копирование ссылки, выход |
| `src/components/VideoGrid.tsx` | `VideoGrid`, `VideoTile` | Сетка видеоплиток, постоянно смонтированный `<video>`, бейдж 🔇, аватар, autoplay-fallback |
| `vite.config.ts` | `defineConfig` | Proxy `/socket.io` → :3001, `host: true`, `basicSsl()` (HTTPS в dev) |
| `tsconfig.app.json` | compilerOptions | Строгий режим: `verbatimModuleSyntax`, `noUnusedLocals/Parameters` |
| `package.json` | scripts | `dev:client` (vite), `dev:server`, зависимости (nanoid, socket.io-client) |

**Ключевые факты:**
- Клиент и сервер общаются **только** по Socket.io. HTTP REST отсутствует.
- В dev Vite проксирует `/socket.io` на `http://localhost:3001` (`vite.config.ts`), поэтому клиент инициализирует сокет как `io()` без явного URL (`src/socket.ts`).
- HTTPS в dev включён через `@vitejs/plugin-basic-ssl` — обязательное условие для `getUserMedia` вне `localhost`.
- TypeScript строгий: `verbatimModuleSyntax`, `noUnusedLocals/Parameters` (влияет на стиль импортов `import type`).
- **ICE-конфиг (`ICE_CONFIG` в `useWebRTC.ts`)** — единственное место, куда в v2 добавляется TURN (см. §10).

---

## 3. Proposed Architecture / High-Level Design

### 3.1 Топология компонентов (v2 — с TURN)

```mermaid
graph TB
  subgraph "Браузер A"
    A_UI["React UI<br/>(App / Room / VideoGrid)"]
    A_RTC["useWebRTC<br/>(RTCPeerConnection mesh)"]
    A_SOCK["socket.io-client"]
  end
  subgraph "Браузер B"
    B_UI["React UI"]
    B_RTC["useWebRTC"]
    B_SOCK["socket.io-client"]
  end
  subgraph "Сервер (Node.js, один инстанс)"
    SRV["Express + Socket.io<br/>server/index.js"]
    MEM[("rooms: Map<br/>(in-memory)")]
  end

  A_SOCK <-->|"signaling + chat<br/>(WSS)"| SRV
  B_SOCK <-->|"signaling + chat"| SRV
  SRV --- MEM
  A_RTC <===>|"P2P media (SRTP/DTLS)"| B_RTC

  A_UI --- A_RTC --- A_SOCK
  B_UI --- B_RTC --- B_SOCK

  STUN["STUN<br/>stun.l.google.com:19302"]
  TURN["TURN / coturn<br/>(prod, relay за NAT)"]
  A_RTC -.->|"ICE gathering"| STUN
  B_RTC -.->|"ICE gathering"| STUN
  A_RTC -.->|"relay при симметричном NAT"| TURN
  B_RTC -.->|"relay при симметричном NAT"| TURN
```

Сигналинг (offer/answer/ICE) и чат идут **через сервер**; аудио/видео — **напрямую** между браузерами, а при невозможности прямого P2P (симметричный NAT) — **через TURN-relay**.

### 3.2 Mesh-топология медиа (фиксировано: до 4 участников)

```mermaid
graph LR
  P1((Участник 1)) --- P2((Участник 2))
  P1 --- P3((Участник 3))
  P1 --- P4((Участник 4))
  P2 --- P3
  P2 --- P4
  P3 --- P4
```

Полный граф: каждый держит `RTCPeerConnection` с каждым. Число соединений = `n·(n-1)/2`; для `n=4` это 6 связей, у каждого клиента до 3 одновременных PC. **SFU не вводится** — потолок 4 подтверждён.

---

## 4. Components & Interfaces

### 4.1 Сервер — `server/index.js`
- **Назначение:** Socket.io-хаб: управление комнатами, релей сигналинга, бродкаст чата и media-state.
- **Зависимости:** `express`, `socket.io`, `cors`, `crypto` (встроенный `randomUUID`).
- **Состояние:** `rooms: Map<roomId, Room>` (см. §5), один процесс.
- **CORS:** разрешены `localhost`, `127.0.0.1` и приватные диапазоны (`10.*`, `192.168.*`, `172.16–31.*`) на любом порту/схеме; в prod — добавить домен фронтенда.

### 4.2 Клиентский singleton — `src/socket.ts`
```ts
const socket = io()      // относительный URL → Vite proxy → :3001
export default socket
```

### 4.3 `src/App.tsx`
- Маршрутизация по `window.location.pathname`, экраны `start | join | room`, агрегатор серверного состояния, edge-кейсы (room-full, потеря соединения, нет WebRTC).
- **State:** `screen`, `roomId`, `myName`, `myId`, `participants`, `messages`, `isFull`, `serverError`, `noWebRTC`.

### 4.4 `src/hooks/useWebRTC.ts`
- **Вход:** `{ socket, participants, myId }`. **Выход:** `{ localStream, remoteStreams, isMicOn, isCamOn, mediaError, toggleMic, toggleCam }`.
- **Ответственность:** захват медиа, mesh `RTCPeerConnection`, perfect negotiation, релей ICE, переключение микрофона/камеры, очистка.
- **v2:** `ICE_CONFIG` расширяется TURN-серверами (URL/username/credential из env, прокинутых в клиент при сборке) — см. §10.

### 4.5 `src/components/Room.tsx`
- **Пропсы:** `{ roomId, myName, myId, participants, messages }`.
- 3 колонки: участники `(N/4)` | видеосетка + управление | чат с автоскроллом. Отправка по Enter, копирование ссылки, выход.

### 4.6 `src/components/VideoGrid.tsx`
- `VideoTile`: `<video>` всегда смонтирован (сохранение `srcObject` при тоггле камеры), аватар-оверлей, бейдж 🔇, зеркалирование своего видео, autoplay-fallback.

---

## 5. Data Model & DB Changes

> **БД отсутствует — подтверждено в v2.** Persистентность чата/звонков не вводится; изменений схемы/миграций нет. Состояние эфемерное, в памяти процесса. История чата (`messages[]`) **намеренно без лимита** (см. §9/§13 — принятый риск).

```mermaid
classDiagram
  class Room {
    participants: Map~socketId, Participant~
    messages: ChatMessage[]
  }
  class Participant {
    id: string  // socket.id
    name: string
    isMicOn: boolean
    isCamOn: boolean
  }
  class ChatMessage {
    id: string  // crypto.randomUUID()
    type: "user" | "system"
    senderId?: string
    senderName?: string
    text: string
    time: number  // Date.now()
  }
  Room "1" --> "*" Participant
  Room "1" --> "*" ChatMessage
```

**Структура:** `rooms: Map<roomId, { participants: Map<socketId, Participant>, messages: ChatMessage[] }>`.

**Жизненный цикл:**
- Комната создаётся при первом `join-room`.
- При `disconnect` участник удаляется; когда `participants.size === 0` — комната удаляется из `rooms` (история теряется).
- `socket.roomId` хранит привязку сокета к комнате.

---

## 6. API / Contracts — Socket.io события

### 6.1 Client → Server

| Событие | Payload | Действие сервера |
|---|---|---|
| `join-room` | `{ roomId: string, name: string }` | Создать комнату при отсутствии; если `size >= 4` → `room-full` и выход; добавить участника (`name.trim().slice(0,30)`, `isMicOn/isCamOn=true`); `socket.join`; `room-joined`; разослать `user-joined`; системное сообщение. |
| `chat-message` | `{ text: string }` | `trim`, непустое, `length <= 500` → `ChatMessage{type:'user'}`; сохранить; `io.to(roomId).emit('chat-message')`. |
| `media-state` | `{ isMicOn: boolean, isCamOn: boolean }` | Обновить флаги участника; разослать остальным. |
| `webrtc-offer` | `{ targetId: string, sdp }` | Релей `io.to(targetId).emit('webrtc-offer', { fromId, sdp })`. |
| `webrtc-answer` | `{ targetId: string, sdp }` | Релей `… { fromId, sdp }`. |
| `webrtc-ice-candidate` | `{ targetId: string, candidate }` | Релей `… { fromId, candidate }`. |
| `disconnect` | — | Удалить участника; пустую комнату удалить; иначе `user-left` + системное сообщение. |

### 6.2 Server → Client

| Событие | Payload |
|---|---|
| `room-joined` | `{ roomId, participants: Participant[], messages: ChatMessage[] }` |
| `room-full` | — |
| `user-joined` | `{ id, name, isMicOn, isCamOn }` |
| `user-left` | `{ id, name }` |
| `chat-message` | `ChatMessage` (user или system) |
| `media-state` | `{ id, isMicOn, isCamOn }` |
| `webrtc-offer` | `{ fromId, sdp }` |
| `webrtc-answer` | `{ fromId, sdp }` |
| `webrtc-ice-candidate` | `{ fromId, candidate }` |

### 6.3 HTTP / роутинг клиента
- REST отсутствует.
- `/room/:id` парсится из `window.location.pathname`; при создании — `history.pushState(null, '', '/room/' + nanoid(8))`. SPA-fallback.

> **v2:** контракты Socket.io не меняются. TURN влияет только на клиентский `ICE_CONFIG`, не на протокол сигналинга.

---

## 7. Data & Control Flows

### 7.1 Создание комнаты и присоединение

```mermaid
sequenceDiagram
  participant A as Браузер A (создатель)
  participant S as Сервер
  participant B as Браузер B (по ссылке)

  A->>A: nanoid(8) → history.pushState(/room/ID)
  A->>S: join-room {roomId:ID, name:"Алиса"}
  S->>S: создать комнату, добавить A
  S-->>A: room-joined {participants:[A], messages:[]}
  Note over A: screen = 'room', getUserMedia()

  B->>S: join-room {roomId:ID, name:"Боб"}
  S->>S: добавить B (size=2)
  S-->>B: room-joined {participants:[A,B], messages:[…]}
  S-->>A: user-joined {id:B, name:"Боб"}
  S-->>A,B: chat-message (system: "Боб присоединился")
```

### 7.2 Установление WebRTC (perfect negotiation, с TURN-fallback)

```mermaid
sequenceDiagram
  participant B as Браузер B
  participant S as Сервер (релей)
  participant A as Браузер A

  Note over B: createPC(A) → addTrack →<br/>onnegotiationneeded
  B->>B: setLocalDescription() (offer)
  B->>S: webrtc-offer {targetId:A, sdp}
  S-->>A: webrtc-offer {fromId:B, sdp}
  Note over A: polite = A.id < B.id?<br/>offerCollision? → нет
  A->>A: setRemoteDescription(offer)
  A->>A: setLocalDescription() (answer)
  A->>S: webrtc-answer {targetId:B, sdp}
  S-->>B: webrtc-answer {fromId:B, sdp}
  B->>B: setRemoteDescription(answer)
  par ICE trickle (host/srflx/relay)
    A->>S: webrtc-ice-candidate → S → B
    B->>S: webrtc-ice-candidate → S → A
  end
  Note over A,B: при невозможности прямого пути —<br/>relay-кандидаты через TURN<br/>ontrack → remoteStreams
```

### 7.3 Glare (одновременные offer) — разрешение

```mermaid
sequenceDiagram
  participant A as A (impolite, id больше)
  participant B as B (polite, id меньше)
  Note over A,B: оба включают камеру одновременно
  A->>B: offer (через релей)
  B->>A: offer (через релей)
  Note over A: получает offer B,<br/>makingOffer=true → collision<br/>impolite → IGNORE
  Note over B: получает offer A,<br/>collision, но polite →<br/>setRemoteDescription (неявный rollback)
  B->>A: answer
  Note over A,B: сходится к одному offer/answer
```

### 7.4 Повторное включение камеры

```mermaid
sequenceDiagram
  participant U as Пользователь
  participant H as useWebRTC
  participant P as Собеседник
  U->>H: toggleCam (выкл)
  H->>H: track.stop(); replaceTrack(null) на всех PC
  H->>P: media-state {isCamOn:false}
  U->>H: toggleCam (вкл)
  H->>H: getUserMedia → replaceTrack(newTrack)
  Note over H: onnegotiationneeded срабатывает сам
  H->>P: webrtc-offer (renegotiation) + media-state {isCamOn:true}
  Note over P: VideoTile: video смонтирован,<br/>srcObject сохранён → видео появляется
```

---

## 8. Error Handling & Edge Cases

| Кейс | Обработка | Где |
|---|---|---|
| Комната заполнена (≥4) | `room-full` → экран 🚫 «Попробовать снова» (`reload`) | `server/index.js`, `App.tsx` |
| Нет доступа к камере/микрофону | Фолбэк на `audio:true`; при полном отказе — `mediaError`, вход без медиа | `useWebRTC.startLocalStream` |
| Браузер без WebRTC | Экран ⚠️ «WebRTC не поддерживается» | `App.tsx` |
| Потеря соединения | `connect_error`/`disconnect` (кроме `io client disconnect`) → баннер; `connect` снимает | `App.tsx` |
| Autoplay заблокирован | `play().catch` → кнопка «▶ Включить звук и видео» | `VideoGrid.tsx` |
| ICE failed/closed | `pc.close()`, удаление из `pcsRef` и `remoteStreams` | `useWebRTC.createPC` |
| ICE-кандидат раньше remoteDescription | `try/catch` вокруг `addIceCandidate` | `useWebRTC.onIce` |
| Симметричный NAT | **TURN-relay** обеспечивает связь (v2) | `ICE_CONFIG` |
| Glare при renegotiation | Perfect negotiation (polite/impolite) | `useWebRTC` |
| Пустое/длинное сообщение | `trim`, `>500` → игнор | оба |
| Выход участника | `disconnect` → `user-left` + системное сообщение | `server/index.js` |

---

## 9. Performance & Scalability

**Подтверждённый профиль (v2): до 4 участников, один инстанс сервера.**

- **Mesh O(n²):** при `n=4` — 6 PC, по 3 исходящих видеопотока с клиента. Жёсткий лимит 4 фиксирован; SFU не вводится.
- **TURN-нагрузка:** при relay весь медиатрафик пары идёт через TURN — это полоса и стоимость на стороне coturn. Закладывать ёмкость исходя из доли клиентов за симметричным NAT (обычно меньшинство; прямой P2P остаётся основным путём).
- **Сервер сигналинга:** трафик мал (SDP/ICE — текст), медиа не проксирует; один инстанс держит множество независимых комнат.
- **Память:** эфемерное состояние; пустые комнаты удаляются. `messages[]` **растёт без лимита** в течение жизни комнаты — принятый риск (короткие звонки → практически несущественно; защита — естественное удаление комнаты при опустошении).
- **Мультиинстанс:** **вне рамок** (решение v2). Если когда-либо понадобится — Redis-adapter + sticky sessions, но в текущем дизайне не предусмотрено.

---

## 10. Security & Compliance

- **Транспорт медиа:** WebRTC шифрует (DTLS-SRTP) — в т.ч. при relay через TURN.
- **Сигналинг:** dev — HTTPS (`basic-ssl`) + WSS; prod — валидный TLS (§12).
- **TURN (v2):** prod-развёртывание coturn. Доступ по **временным (ephemeral) учёткам** (HMAC по shared secret, TTL) вместо статических логинов — чтобы кредами нельзя было злоупотреблять. `ICE_CONFIG`:
  ```ts
  const ICE_CONFIG: RTCConfiguration = {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'turn:turn.example.com:3478',
        username: '<ephemeral>', credential: '<hmac>' },
    ],
  }
  ```
  Креды получать с сервера (короткоживущие), не хардкодить в бандл.
- **XSS:** ввод рендерится только через JSX `{переменная}`; `dangerouslySetInnerHTML` не используется. Сервер хранит сырой текст. ⚠️ Инвариант: не вводить `dangerouslySetInnerHTML`/не отдавать данные в не-React контекст без экранирования.
- **Валидация:** имя — `trim().slice(0,30)` (сервер) + паттерн `/^[А-Яа-яA-Za-z0-9 \-]+$/` и `onInput` (клиент); сообщение — `trim`, `≤500`.
- **Авторизация (подтверждено v2):** отсутствует — знание `roomId` (nanoid, 8 символов) = доступ. **Риск «security by obscurity» принят** продуктовой командой. Рекомендация-смягчение (не обязательная): энтропия `nanoid(8)` ≈ 47 бит — практически неперебираема; для повышения приватности можно увеличить длину id без изменения архитектуры.
- **PII / compliance:** персональные данные не хранятся постоянно; cookie/трекинга нет.

---

## 11. Testing Strategy

**Реализованные проверки:**
- **Статическая:** `tsc -b --noEmit`, grep-инварианты (нет `escapeHtml`, нет ручного `createOffer`, нет `dangerouslySetInnerHTML`).
- **Интеграционные headless-тесты** (`socket.io-client` из `server/`): чат-флоу, лимит 4 → room-full, user-left; сигналинг-релей (offer/answer/ice + `fromId`); media-state (late-join sync + realtime); отсутствие двойного экранирования.

**Рекомендуемое дополнение:**
- Юнит-тесты `useWebRTC` с мок-`RTCPeerConnection` (glare-ветки polite/impolite).
- E2E (Playwright, `--use-fake-device-for-media-stream`) — медиа-флоу и toggle-кейсы.
- **TURN (v2):** проверка `iceTransportPolicy: 'relay'` в стейджинге — форсировать relay и убедиться, что связь устанавливается (валидация coturn и кредов).

**Ручная проверка:** реальное видео, autoplay, тест с нескольких устройств по LAN (HTTPS).

---

## 12. Deployment & Migration Plan

**Dev:**
- `npm install` (корень) + `cd server && npm install`.
- Терминал 1: `npm run dev:server` (:3001). Терминал 2: `npm run dev:client` (Vite, :5173, HTTPS, host).
- LAN-тест: `https://<lan-ip>:5173`, принять self-signed сертификат на устройстве.

**Prod:**
1. Сборка клиента: `npm run build` → статика (`dist/`) на CDN/статик-хост.
2. Сервер сигналинга: Node за reverse-proxy (nginx) с валидным TLS, проксирование WebSocket (`Upgrade`). **Один инстанс** (подтверждено).
3. Заменить `basic-ssl` на реальный сертификат.
4. Параметризовать порт/CORS/STUN/**TURN** через переменные окружения.
5. **Развернуть TURN (coturn):** публичный адрес, порты `3478/udp+tcp` (и `5349` для TLS), ephemeral-креды по shared secret; добавить TURN в `ICE_CONFIG` клиента и эндпоинт выдачи кредов.

**Миграция:** БД нет → миграций данных нет. Рестарт сервера обрывает активные комнаты (приемлемо). Введение TURN — аддитивно, обратной несовместимости в сигналинге нет.

---

## 13. Risks & Mitigations

| Риск | Влияние | Решение / статус (v2) |
|---|---|---|
| Симметричный NAT без relay | Звонок не устанавливается | **Решено:** TURN (coturn) в prod |
| Стоимость/полоса TURN | Расходы при relay-трафике | Мониторинг доли relay; ephemeral-креды; ёмкость по нагрузке |
| Mesh не масштабируется >4 | Деградация CPU/upload | **Принято:** жёсткий лимит 4, SFU вне рамок |
| In-memory, один инстанс | Рестарт теряет комнаты; нет горизонтального масштаба | **Принято:** один инстанс; Redis-adapter вне рамок |
| `roomId` = единственный секрет | Утечка ссылки = доступ | **Принято** (security by obscurity); опц. — длиннее id |
| Неогр. рост `messages[]` | Память при очень долгих сессиях | **Принято:** короткие звонки; комната чистится при опустошении |
| XSS-инвариант хрупкий | Будущий `dangerouslySetInnerHTML` откроет дыру | Линт-правило / запрет в ревью |
| Glare в редких гонках | Залипание соединения | Реализован perfect negotiation; покрыть юнит-тестами |
| Self-signed в dev | Трение при LAN-тесте | Документировано; prod — валидный TLS |

---

## 14. Open Questions / TBD

**Решено в v2 (ранее открытые):**
- ✅ **TURN** — разворачивается coturn в prod (ephemeral-креды).
- ✅ **Приватность** — доступ по `roomId`, риск принят.
- ✅ **Масштаб** — до 4 участников, один инстанс; SFU и мультиинстанс вне рамок.
- ✅ **История чата** — в памяти, без лимита; риск принят.

**Остаются открытыми:**
1. **TURN-провайдер и бюджет:** self-hosted coturn vs управляемый сервис (Twilio/Cloudflare), кто несёт стоимость relay-трафика?
2. **Эндпоинт выдачи TURN-кредов:** формат и TTL ephemeral-учёток (REST на сигналинг-сервере или отдельный сервис).
3. **Двойной `trim` в `chat-message`** (`server/index.js`, строки 87 и 95) — косметическая избыточность; убирать ли (тривиальная правка вне дизайна).
4. **i18n:** интерфейс хардкодом на русском — планируется ли мультиязычность?
5. **Аудит:** при «без БД» — нужен ли хотя бы операционный лог подключений (без контента) для диагностики?
