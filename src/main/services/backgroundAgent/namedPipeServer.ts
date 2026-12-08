import * as crypto from 'crypto';
import * as net from 'net';
import type { PipeRpcRequest, PipeRpcResponse } from './types';

function constantTimeTokenMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Authenticated local IPC server over Windows Named Pipes (\\.\pipe\...) or Unix domain sockets.
 * Enforces per-session CSPRNG token authentication on every request.
 */
export class AuthenticatedNamedPipeServer {
  public readonly pipeName: string;
  private readonly authToken: string;
  private readonly handler: (req: PipeRpcRequest) => Promise<unknown>;
  private server: net.Server | null = null;

  constructor(options: {
    pipeName: string;
    authToken: string;
    onRequest: (req: PipeRpcRequest) => Promise<unknown>;
  }) {
    if (!options.authToken || options.authToken.length < 16) {
      throw new Error('Named pipe server requires a strong per-session authToken.');
    }
    this.pipeName = options.pipeName;
    this.authToken = options.authToken;
    this.handler = options.onRequest;
  }

  public async start(): Promise<void> {
    if (this.server) return;
    await new Promise<void>((resolve, reject) => {
      const srv = net.createServer((socket) => {
        let buffer = '';
        socket.on('data', async (chunk) => {
          buffer += chunk.toString('utf-8');
          if (buffer.length > 512 * 1024) {
            socket.destroy();
            return;
          }
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) continue;
            let req: PipeRpcRequest;
            try {
              req = JSON.parse(line) as PipeRpcRequest;
            } catch {
              const errResp: PipeRpcResponse = {
                requestId: 'unknown',
                success: false,
                errorCode: 'ERR_PIPE_MALFORMED_JSON',
                error: 'Invalid JSON RPC frame.',
              };
              socket.write(`${JSON.stringify(errResp)}\n`);
              continue;
            }

            if (
              !req ||
              typeof req.authToken !== 'string' ||
              !constantTimeTokenMatch(req.authToken, this.authToken)
            ) {
              const authErr: PipeRpcResponse = {
                requestId: String(req?.requestId || 'unknown'),
                success: false,
                errorCode: 'ERR_PIPE_UNAUTHENTICATED',
                error: 'Named pipe authentication rejected.',
              };
              socket.write(`${JSON.stringify(authErr)}\n`);
              socket.end();
              return;
            }

            try {
              const data = await this.handler(req);
              const okResp: PipeRpcResponse = {
                requestId: req.requestId,
                success: true,
                data,
              };
              socket.write(`${JSON.stringify(okResp)}\n`);
            } catch (err: any) {
              const failResp: PipeRpcResponse = {
                requestId: req.requestId,
                success: false,
                errorCode: 'ERR_PIPE_HANDLER',
                error: err?.message || 'Background agent handler failed.',
              };
              socket.write(`${JSON.stringify(failResp)}\n`);
            }
          }
        });
      });

      srv.on('error', reject);
      srv.listen(this.pipeName, () => {
        this.server = srv;
        resolve();
      });
    });
  }

  public async stop(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve) => {
      this.server!.close(() => {
        this.server = null;
        resolve();
      });
    });
  }
}

export async function sendAuthenticatedPipeRequest(
  pipeName: string,
  authToken: string,
  method: PipeRpcRequest['method'],
  params?: Record<string, unknown>,
  timeoutMs = 5000
): Promise<PipeRpcResponse> {
  return await new Promise<PipeRpcResponse>((resolve, reject) => {
    const requestId = `pipe-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const client = net.createConnection(pipeName);
    let buffer = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        client.destroy();
        reject(new Error(`Named pipe request '${method}' timed out after ${timeoutMs}ms.`));
      }
    }, timeoutMs);

    client.on('connect', () => {
      const payload: PipeRpcRequest = {
        requestId,
        authToken,
        method,
        params,
      };
      client.write(`${JSON.stringify(payload)}\n`);
    });

    client.on('data', (chunk) => {
      buffer += chunk.toString('utf-8');
      const nlIdx = buffer.indexOf('\n');
      if (nlIdx !== -1 && !settled) {
        settled = true;
        clearTimeout(timer);
        const line = buffer.slice(0, nlIdx).trim();
        client.end();
        try {
          resolve(JSON.parse(line) as PipeRpcResponse);
        } catch {
          reject(new Error('Invalid JSON response from named pipe server.'));
        }
      }
    });

    client.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
  });
}
