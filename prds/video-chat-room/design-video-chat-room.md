# Technical Design Document — `video-chat-room`

| | |
|---|---|
| **Feature name** | video-chat-room |
| **Status** | Implemented |
| **Stack** | React 19 + TypeScript (Vite 8), Node.js + Express 4 + Socket.io 4, WebRTC mesh |
| **Persistence** | None (in-memory `Map` on server) |
| **Auth** | None |
| **Max participants** | 4 per room |
| **ICE** | STUN only (`stun:stun.l.google.com:19302`) |

> Примечание: правило `prd-design.mdc`, упомянутое в задаче, в репозитории отсутствует. Документ построен по 14-разделовой структуре, заданной в постановке.

---

## 1. Overview / Контекст

`video-chat-room` — это веб-приложение для групповых видеозвонков на 2–4 человека с текстовым чатом. Пользователь создаёт комнату, получает шаренную ссылку (`/room/:id`), остальные присоединяются по ней. Видео и аудио передаются напрямую между браузерами (P2P mesh через WebRTC), сервер выступает только как **сигналинг-релей** и хранилище эфемерного состояния комнаты.

**Цели:**
- Мгновенный запуск звонка без регистрации и без БД.
- Низкая задержка медиа за счёт P2P (mesh).
- Текстовый чат с историей в рамках жизни комнаты.
- Индикация состояния микрофона/камеры у всех участников.

**Не-цели (явно вне рамок):**
- Аутентификация/авторизация, постоянное хранение, запись звонка.
- Масштабирование за пределы 4 участников (mesh не предназначен для большего).
- TURN-релей (работа за симметричным NAT не гарантируется).
- Мобильные нативные клиенты.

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
- HTTPS в dev включён через `@vitejs/plugin-basic-ssl` — обязательное условие для `getUserMedia` вне `localhost` (тест с других устройств в LAN).
- TypeScript строгий: `verbatimModuleSyntax`, `noUnusedLocals/Parameters` (влияет на стиль импортов `import type`).

---

## 3. Proposed Architecture / High-Level Design

> Архитектура уже реализована; раздел описывает фактическую топологию.

### 3.1 Топология компонентов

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
  subgraph "Сервер (Node.js)"
    SRV["Express + Socket.io<br/>server/index.js"]
    MEM[("rooms: Map<br/>(in-memory)")]
  end

  A_SOCK <-->|"signaling + chat<br/>(WebSocket)"| SRV
  B_SOCK <-->|"signaling + chat"| SRV
  SRV --- MEM
  A_RTC <===>|"P2P media + ICE<br/>(SRTP/DTLS)"| B_RTC

  A_UI --- A_RTC --- A_SOCK
  B_UI --- B_RTC --- B_SOCK

  STUN["Google STUN<br/>stun.l.google.com:19302"]
  A_RTC -.->|"ICE gathering"| STUN
  B_RTC -.->|"ICE gathering"| STUN
```

Сигналинг (offer/answer/ICE) и чат идут **через сервер**; аудио/видео — **напрямую** между браузерами.

### 3.2 Mesh-топология медиа (до 4 участников)

```mermaid
graph LR
  P1((Участник 1)) --- P2((Участник 2))
  P1 --- P3((Участник 3))
  P1 --- P4((Участник 4))
  P2 --- P3
  P2 --- P4
  P3 --- P4
```

Полный граф: каждый держит `RTCPeerConnection` с каждым. Число соединений = `n·(n-1)/2`; для `n=4` это 6 связей, у каждого клиента до 3 одновременных PC.

---

## 4. Components & Interfaces

### 4.1 Сервер — `server/index.js`
- **Назначение:** Socket.io-хаб: управление комнатами, релей сигналинга, бродкаст чата и media-state.
- **Зависимости:** `express`, `socket.io`, `cors`, `crypto` (встроенный `randomUUID`).
- **Состояние:** `rooms: Map<roomId, Room>` (см. §5).
- **CORS:** разрешены `localhost`, `127.0.0.1` и приватные диапазоны (`10.*`, `192.168.*`, `172.16–31.*`) на любом порту/схеме — для LAN-тестов.
- **Без аргумента origin** (запросы не из браузера, напр. тесты) — пропускаются.

### 4.2 Клиентский singleton — `src/socket.ts`
```ts
const socket = io()      // относительный URL → Vite proxy → :3001
export default socket
```
Единственный инстанс на всё приложение; листенеры навешиваются/снимаются в `useEffect`.

### 4.3 `src/App.tsx`
- **Назначение:** маршрутизация по `window.location.pathname`, экраны `start | join | room`, агрегатор серверного состояния (`participants`, `messages`), обработка edge-кейсов (room-full, потеря соединения, нет WebRTC).
- **Интерфейс (внутренний state):** `screen`, `roomId`, `myName`, `myId`, `participants`, `messages`, `isFull`, `serverError`, `noWebRTC`.

### 4.4 `src/hooks/useWebRTC.ts`
- **Вход (`Props`):** `{ socket, participants, myId }`.
- **Выход:** `{ localStream, remoteStreams, isMicOn, isCamOn, mediaError, toggleMic, toggleCam }`.
- **Ответственность:** захват локального медиа, mesh из `RTCPeerConnection`, **perfect negotiation** (glare-protection), релей ICE, переключение микрофона/камеры, очистка ресурсов.

### 4.5 `src/components/Room.tsx`
- **Пропсы:** `{ roomId, myName, myId, participants, messages }`.
- **Layout:** 3 колонки — список участников `(N/4)` | видеосетка + кнопки управления | чат с автоскроллом.
- **Чат:** trim, отправка по Enter (без Shift), копирование ссылки, выход (`socket.disconnect()` → `/`).

### 4.6 `src/components/VideoGrid.tsx`
- **Пропсы:** `{ localStream, remoteStreams, participants, myName, myId, isMicOn, isCamOn }`.
- `VideoTile`: `<video>` **всегда смонтирован** (иначе теряется `srcObject` при выкл/вкл камеры), аватар 👤 показывается оверлеем, бейдж 🔇 при выключенном микрофоне. Своё видео зеркалится (`scaleX(-1)`) и `muted`.
- **Autoplay fallback:** при отклонённом `play()` показывается кнопка «▶ Включить звук и видео».

---

## 5. Data Model & DB Changes

> **БД отсутствует.** Постоянного хранилища нет, изменений схемы / миграций не требуется. Всё состояние — эфемерное, в памяти процесса сервера (`Map`), живёт только на время существования комнаты. Ниже — модель этого in-memory состояния.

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
- При `disconnect` участник удаляется; когда `participants.size === 0` — комната **удаляется** из `rooms` (сборка мусора, история теряется).
- `socket.roomId` хранит привязку сокета к комнате (используется в `chat-message`, `media-state`, `disconnect`).

**Клиентские типы** (`src/types.ts`) зеркалят серверные; `Participant.isMicOn/isCamOn` — опциональные.

---

## 6. API / Contracts — Socket.io события

### 6.1 Client → Server

| Событие | Payload | Действие сервера |
|---|---|---|
| `join-room` | `{ roomId: string, name: string }` | Создать комнату при отсутствии; если `size >= 4` → `room-full` и выход; добавить участника (`name.trim().slice(0,30)`, `isMicOn/isCamOn=true`); `socket.join`; ответить `room-joined`; разослать `user-joined`; системное сообщение в чат. |
| `chat-message` | `{ text: string }` | Валидация: `trim`, непустое, `length <= 500`; создать `ChatMessage{type:'user'}`; сохранить; `io.to(roomId).emit('chat-message')` (всем включая отправителя). |
| `media-state` | `{ isMicOn: boolean, isCamOn: boolean }` | Обновить флаги участника; разослать остальным (`socket.to(roomId)`). |
| `webrtc-offer` | `{ targetId: string, sdp }` | Релей: `io.to(targetId).emit('webrtc-offer', { fromId, sdp })`. |
| `webrtc-answer` | `{ targetId: string, sdp }` | Релей: `… { fromId, sdp }`. |
| `webrtc-ice-candidate` | `{ targetId: string, candidate }` | Релей: `… { fromId, candidate }`. |
| `disconnect` | — (служебное) | Удалить участника; пустую комнату удалить; иначе `user-left` + системное сообщение. |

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
- Клиентский «роутинг»: `/room/:id` парсится из `window.location.pathname` при монтировании; при создании комнаты — `history.pushState(null, '', '/room/' + nanoid(8))`. SPA-fallback обеспечивает Vite dev-сервер.

---

## 7. Data & Control Flows

### 7.1 Создание комнаты и присоединение второго участника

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

### 7.2 Установление WebRTC-соединения (perfect negotiation)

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
  par ICE trickle
    A->>S: webrtc-ice-candidate → S → B
    B->>S: webrtc-ice-candidate → S → A
  end
  Note over A,B: ontrack → remoteStreams,<br/>P2P media flows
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
  Note over P: VideoTile: <video> уже смонтирован,<br/>srcObject сохранён → видео появляется
```

---

## 8. Error Handling & Edge Cases

| Кейс | Обработка | Где |
|---|---|---|
| Комната заполнена (≥4) | Сервер шлёт `room-full`; клиент показывает экран 🚫 с «Попробовать снова» (`reload`) | `server/index.js`, `App.tsx` |
| Нет доступа к камере/микрофону | Фолбэк на `audio:true` only; при полном отказе — `mediaError`, вход без медиа | `useWebRTC.startLocalStream` |
| Браузер без WebRTC | Экран ⚠️ «WebRTC не поддерживается» вместо приложения (`!window.RTCPeerConnection`) | `App.tsx` |
| Потеря соединения | `connect_error` / `disconnect` (кроме `io client disconnect`) → баннер; `connect` снимает баннер | `App.tsx` |
| Autoplay заблокирован | `play().catch` → кнопка «▶ Включить звук и видео» | `VideoGrid.tsx` |
| ICE failed/closed | `pc.close()`, удаление из `pcsRef` и `remoteStreams` | `useWebRTC.createPC` |
| ICE-кандидат раньше remoteDescription | `try/catch` вокруг `addIceCandidate` | `useWebRTC.onIce` |
| Glare при renegotiation | Perfect negotiation (polite/impolite) | `useWebRTC` |
| Пустое/слишком длинное сообщение | `trim`, `>500` → игнор на сервере и на клиенте | оба |
| Выход участника | `disconnect` → `user-left` + системное сообщение; пустая комната удаляется | `server/index.js` |

---

## 9. Performance & Scalability

- **Mesh O(n²):** при `n=4` — 6 PC всего, по 3 исходящих видеопотока с клиента. Это практический потолок mesh; деградация по CPU/upload растёт квадратично. Жёсткий лимит 4 — осознанное ограничение.
- **Сервер:** трафик сигналинга мал (SDP/ICE — текст), медиа сервер не проксирует → низкая нагрузка, легко держит много независимых комнат на одном инстансе.
- **Память:** только эфемерное состояние комнат; освобождается при опустошении комнаты. Утечки нет, т.к. пустые комнаты удаляются.
- **Чат:** `messages[]` растёт без ограничений в течение жизни комнаты — для коротких звонков несущественно, но это потенциальный неограниченный рост (см. §13).
- **Клиент:** перерисовки списков по ключам; видеоэлементы не размонтируются при тоггле камеры (меньше дёрганья DOM).

**Горизонтальное масштабирование:** текущее in-memory состояние привязывает комнату к одному процессу. Для нескольких инстансов потребуется `@socket.io/redis-adapter` + sticky sessions (вне текущих рамок).

---

## 10. Security & Compliance

- **Транспорт медиа:** WebRTC по умолчанию шифрует (DTLS-SRTP) — аудио/видео between peers зашифрованы.
- **Сигналинг:** в dev — HTTPS (`basic-ssl`) + WSS через прокси. В prod необходим валидный TLS (см. §12).
- **XSS:** пользовательский ввод (имена, тексты) рендерится **только** через JSX `{переменная}` — React экранирует. `dangerouslySetInnerHTML` не используется нигде. Сервер хранит сырой текст (серверное HTML-экранирование убрано во избежание двойного экранирования; защита держится на JSX). ⚠️ Инвариант: нельзя вводить `dangerouslySetInnerHTML` или отдавать эти данные в не-React/HTML контекст без явного экранирования.
- **Валидация ввода:** имя — `trim().slice(0,30)` на сервере + клиентский паттерн `/^[А-Яа-яA-Za-z0-9 \-]+$/` и санитайзер `onInput`; сообщение — `trim`, `≤500`.
- **CORS:** ограничен localhost + приватными LAN-диапазонами (regex), origin не из браузера пропускается.
- **Авторизация:** отсутствует — знание `roomId` (nanoid, 8 символов) = доступ. Это «security by obscurity»; для приватных звонков недостаточно (см. §13).
- **PII / compliance:** персональные данные не хранятся постоянно; нет cookie/трекинга.

---

## 11. Testing Strategy

**Реализованные проверки (в ходе разработки):**
- **Статическая:** `tsc -b --noEmit` (строгий режим), grep-проверки инвариантов (нет `escapeHtml`, нет ручного `createOffer`, нет `dangerouslySetInnerHTML`).
- **Интеграционные headless-тесты** на `socket.io-client` (запускались из `server/`):
  - чат-флоу: join, user-joined, chat-message, trim, лимит 4 → room-full, user-left;
  - сигналинг-релей: offer/answer/ice доходят с корректным `fromId`;
  - media-state: late-join sync + real-time трансляция;
  - отсутствие двойного экранирования (`<b>` остаётся сырым).

**Рекомендуемое дополнение:**
- Юнит-тесты `useWebRTC` с мок-`RTCPeerConnection` (особенно glare-ветки polite/impolite).
- E2E с двумя headless-браузерами (Playwright, `--use-fake-device-for-media-stream`) для проверки реального медиа-флоу и toggle-кейсов.
- Нагрузочный тест на множество параллельных комнат.

**Ручная проверка (требует браузера):** реальное видео с камеры, autoplay, тест с нескольких устройств по LAN (HTTPS).

---

## 12. Deployment & Migration Plan

**Dev:**
- `npm install` (корень) + `cd server && npm install`.
- Терминал 1: `npm run dev:server` (node, :3001). Терминал 2: `npm run dev:client` (Vite, :5173, HTTPS, host).
- LAN-тест: `https://<lan-ip>:5173`, принять self-signed сертификат на каждом устройстве (нужно для `getUserMedia`).

**Prod (рекомендации, не реализовано):**
1. Сборка клиента: `npm run build` → статика (`dist/`) на CDN/статик-хост.
2. Сервер: Node-процесс за reverse-proxy (nginx) с валидным TLS; проксировать WebSocket (`Upgrade` заголовки).
3. Заменить `basic-ssl` (dev-only) на реальный сертификат.
4. Параметризовать порт/CORS/STUN через переменные окружения.
5. Добавить **TURN**-сервер (coturn) для участников за симметричным NAT.

**Миграция:** состояние эфемерное, БД нет → миграции данных не требуются. Рестарт сервера обрывает все активные комнаты (приемлемо для текущего профиля).

---

## 13. Risks & Mitigations

| Риск | Влияние | Митигация |
|---|---|---|
| Только STUN, нет TURN | Звонок не устанавливается за симметричным NAT | Добавить TURN (coturn) в prod |
| Mesh не масштабируется >4 | Деградация CPU/upload | Жёсткий лимит 4; для большего — перейти на SFU |
| In-memory состояние | Рестарт/несколько инстансов теряют комнаты | Redis-adapter + sticky sessions при масштабировании |
| `roomId` = единственный секрет | Подбор/утечка ссылки = доступ | Длиннее id / токены доступа / PIN на комнату |
| Неогр. рост `messages[]` | Память при очень долгих сессиях | Кольцевой буфер / лимит истории |
| XSS-инвариант хрупкий | Будущий `dangerouslySetInnerHTML` откроет дыру | Линт-правило, запрет в ревью; либо вернуть серверную санитизацию для не-React потребителей |
| Glare в редких гонках | Залипание соединения | Реализован perfect negotiation; покрыть юнит-тестами |
| Self-signed в dev | Трение при LAN-тесте | Документировано; в prod — валидный TLS |

---

## 14. Open Questions / TBD

1. **TURN:** разворачивать ли coturn для гарантии связи за NAT, и кто несёт его стоимость трафика?
2. **Приватность комнат:** достаточно ли `roomId`-секрета, или нужен PIN / список допущенных?
3. **Лимит истории чата:** вводить ли максимум сообщений / TTL комнаты при простое?
4. **Масштабирование:** ожидается ли мультиинстанс (тогда Redis-adapter) и/или >4 участников (тогда SFU вместо mesh)?
5. **Двойной `trim` в `chat-message`** (`server/index.js`: строки 87 и 95) — косметическая избыточность; убирать ли.
6. **Персистентность:** нужен ли хоть какой-то лог звонков/сообщений для аудита?
7. **i18n:** интерфейс хардкодом на русском — планируется ли мультиязычность?
```mermaid
%% конец документа
```
