# Streaming IPC API Contract

## Channels (`src/shared/constants.ts`)

- `CHAT_STREAM_START` (`jarvis:chat:stream-start`): `sendMessageStream(requestId: string, text: string) => Promise<{ accepted: boolean; requestId: string; error?: string }>`
- `CHAT_STREAM_CANCEL` (`jarvis:chat:stream-cancel`): `cancelMessageStream(requestId: string) => Promise<boolean>`
- `CHAT_STREAM_EVENT` (`jarvis:chat:stream-event`): Main -> Renderer push channel emitting `ChatStreamEvent`

## Lifecycle States (`StreamLifecycleState`)

`IDLE` | `CONNECTING` | `STREAMING` | `COMPLETED` | `CANCELLED` | `FAILED`

## Event Payload (`ChatStreamEvent`)

```typescript
export interface ChatStreamEvent {
  requestId: string;
  type: 'start' | 'delta' | 'complete' | 'cancelled' | 'error';
  state: StreamLifecycleState;
  delta?: string;
  message?: ChatMessage;
  provider?: string;
  modelUsed?: string;
  failoverOccurred?: boolean;
  error?: { code: string; message: string; provider?: string };
}
```
