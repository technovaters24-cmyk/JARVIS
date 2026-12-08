# J.A.R.V.I.S. Cloud Communication Protocol (`CLOUD_PROTOCOL.md`)

> **Mission 07 — P1**  
> **Protocol Version:** `CLOUD_PROTOCOL_VERSION = '1.0.0'`

---

## 1. Overview

The `src/main/services/cloudProtocol/` module defines the wire contracts, runtime envelope validation, connection lifecycle manager, cloud memory client interface, and cloud hosting provider abstraction used between the lightweight Windows client and the J.A.R.V.I.S. Cloud Brain.

> **Honest Scope:** No external J.A.R.V.I.S. cloud backend server is deployed yet. Protocol validation, WebSocket lifecycle, backoff/jitter reconnection, and graceful shutdown are verified against an injectable `WebSocketLike` mock transport in `tests/cloudArchitecture.test.ts`, and `UnconfiguredCloudHostingProvider` reports its unconfigured status transparently.

---

## 2. Envelope Contract (`CloudEnvelope`)

Defined in [`types.ts`](../src/main/services/cloudProtocol/types.ts) and validated in [`validation.ts`](../src/main/services/cloudProtocol/validation.ts):

```ts
export interface CloudEnvelope<T = Record<string, unknown>> {
  version: typeof CLOUD_PROTOCOL_VERSION; // '1.0.0'
  messageId: string;
  correlationId: string;
  sessionId: string;
  timestamp: string;
  type: CloudMessageType;
  payload: T;
}
```

### Supported `CloudMessageType` Values (16)

1. `client.register`
2. `auth.challenge`
3. `auth.verify`
4. `heartbeat.ping`
5. `heartbeat.pong`
6. `chat.request`
7. `chat.response`
8. `task.create`
9. `task.update`
10. `tool.request`
11. `tool.result`
12. `approval.request`
13. `approval.response`
14. `task.cancel`
15. `cloud.shutdown`
16. `error`

### Runtime Validation Rules (`validateCloudEnvelope`)

- Rejects non-objects, arrays, and missing required string fields (`messageId`, `correlationId`, `sessionId`, `timestamp`, `type`).
- Rejects any `version` other than `'1.0.0'`.
- Rejects unknown `type` values outside the 16 allowed message types.
- Blocks prototype-pollution keys (`__proto__`, `constructor`, `prototype`).
- Requires `payload` to be a plain non-array object.

---

## 3. Connection Manager (`CloudConnectionManager`)

Implemented in [`cloudConnectionManager.ts`](../src/main/services/cloudProtocol/cloudConnectionManager.ts):

- **Endpoint Security (`isSecureCloudEndpoint`):**
  - Allows `https://` and `wss://` for remote cloud endpoints (normalizes `https://` -> `wss://`).
  - Allows `http://` and `ws://` **strictly for loopback** (`127.0.0.1`, `localhost`, `::1`, `[::1]`) during local testing.
  - Rejects plaintext `http://` / `ws://` on any non-loopback host.
- **Connection States (`CloudConnectionState`):**
  `DISCONNECTED` | `CONNECTING` | `AUTHENTICATING` | `CONNECTED` | `RECONNECTING` | `SHUTTING_DOWN` | `ERROR`.
- **Auth Challenge Handshake:** Sends `client.register` on socket open; waits for `auth.challenge` nonce and responds with `auth.verify` containing an HMAC/digest (`tokenDigest`) before transitioning to `CONNECTED`.
- **Reconnect Backoff:** `computeBackoffWithJitter(attempt, baseMs = 1000, maxMs = 30000)` computes exponential backoff capped at `maxMs` plus bounded random jitter.
- **Heartbeat & Correlation Tracking:** Sends `heartbeat.ping` with sequence number and active task count; matches `correlationId` for request/response promises.
- **Graceful Cloud Shutdown:** Handles `cloud.shutdown` by entering `SHUTTING_DOWN` and suppressing unintended reconnect loops.

---

## 4. Cloud Memory & Hosting Abstractions

- **Cloud Memory Interface (`ICloudMemoryClient` in `cloudMemoryTypes.ts`):** Defines remote conversation turn append, semantic/FTS search, preference sync, and task audit history retrieval so long-term memory resides on the cloud side rather than duplicating it locally.
- **Cloud Hosting Abstraction (`ICloudHostingSessionProvider` in `cloudHostingSession.ts`):** Separates local execution from cloud compute provisioning (`provisionSession`, `getSessionStatus`, `terminateSession`). `UnconfiguredCloudHostingProvider` returns `status: 'unconfigured'` until a real cloud backend URL and credentials are supplied.
