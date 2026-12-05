# Streaming AI Architecture

**Implemented Modules:**
- `src/main/services/providers/sseStream.ts` (`consumeSseStream`)
- `src/main/services/providers/{geminiProvider,groqProvider,localProvider}.ts` (`streamResponse`)
- `src/main/services/routing/providerRouter.ts` (`routeAndStream`)
- `src/main/services/chatService.ts` (`handleUserMessageStream`, `cancelStream`, `cancelAllStreams`)
- `src/renderer/App.tsx`, `ChatInterface.tsx`, `MessageBubble.tsx`

---

## 1. End-to-End Flow

See [streaming-ai-pipeline.mmd](../diagrams/streaming-ai-pipeline.mmd).

1. Renderer creates a unique `requestId`, displays the user message + empty assistant placeholder immediately, and invokes `window.jarvisAPI.sendMessageStream(requestId, text)`.
2. Electron main validates sender & input (`assertTrustedIpcSender`, `validateChatInput`), registers an `AbortController` in `ChatService.activeStreams`, and routes via `ProviderRouter.routeAndStream()`.
3. `GeminiProvider` calls `:streamGenerateContent?alt=sse`, `GroqProvider` calls `/v1/chat/completions` (`stream: true`), and `LocalAIProvider` reads Ollama NDJSON or OpenJarvis/OpenAI SSE.
4. `App.tsx` batches incremental tokens in 40 ms intervals (`React.memo` on `MessageBubble`) and `ChatInterface.tsx` preserves user scroll position when scrolled upward.
5. Clicking `STOP` invokes `cancelMessageStream(requestId)`, aborting the underlying `fetch` socket immediately. Closing the Electron window calls `cancelAllStreams()`.

## 2. Failover Boundary Rule

Failover from a primary provider to `backupProvider` is permitted **only before any delta chunk is emitted** (`!emittedDelta`). Once tokens begin rendering, mid-stream network drops surface a structured error rather than stitching two models' outputs together.
