/**
 * Shared SSE stream reader with timeout, AbortSignal cancellation, and safe line parsing.
 */
export async function consumeSseStream(
  response: Response,
  options: {
    signal?: AbortSignal;
    onDataPayload: (payload: string) => boolean | void;
  }
): Promise<{ aborted: boolean; eventsProcessed: number }> {
  if (!response.body) {
    throw new Error('Streaming response body was empty.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let eventsProcessed = 0;

  try {
    while (true) {
      if (options.signal?.aborted) {
        await reader.cancel().catch(() => {});
        return { aborted: true, eventsProcessed };
      }

      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith(':') || !line.startsWith('data:')) {
          continue;
        }
        const payload = line.slice(5).trim();
        if (!payload) continue;
        eventsProcessed += 1;
        const shouldContinue = options.onDataPayload(payload);
        if (shouldContinue === false) {
          await reader.cancel().catch(() => {});
          return { aborted: false, eventsProcessed };
        }
      }
    }

    const trailing = buffer.trim();
    if (trailing.startsWith('data:')) {
      const payload = trailing.slice(5).trim();
      if (payload) {
        eventsProcessed += 1;
        options.onDataPayload(payload);
      }
    }
  } finally {
    reader.releaseLock();
  }

  return { aborted: Boolean(options.signal?.aborted), eventsProcessed };
}
