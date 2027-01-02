import type { TestClient } from './auth-helpers.js';

export interface SseMessage {
  event: string;
  data: unknown;
}

/**
 * A live-update stream as a test sees it. Reads the server-sent events in the background and lets
 * a test wait for the next one (with a time limit, so a missing message fails instead of hanging).
 */
export class SseStream {
  private readonly queue: SseMessage[] = [];
  /** Lines starting with ":" (the server's heartbeat) */
  readonly comments: string[] = [];
  readonly retry: number[] = [];
  private waiting: ((message: SseMessage | null) => void) | null = null;
  private done = false;
  private readonly abort = new AbortController();
  readonly ended: Promise<void>;

  private constructor(
    readonly status: number,
    readonly headers: Headers,
    body: ReadableStream<Uint8Array> | null,
  ) {
    this.ended = this.pump(body);
  }

  static async open(baseUrl: string, client: TestClient, path: string): Promise<SseStream> {
    const cookies = ['th_access', 'th_refresh']
      .map((name) => [name, client.cookie(name)] as const)
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => `${name}=${value}`)
      .join('; ');
    const controller = new AbortController();
    const res = await fetch(`${baseUrl}${path}`, {
      headers: { Cookie: cookies, Accept: 'text/event-stream' },
      signal: controller.signal,
    });
    const stream = new SseStream(res.status, res.headers, res.body);
    // Wire the controller we passed to fetch to this stream's close()
    stream.abort.signal.addEventListener('abort', () => controller.abort());
    return stream;
  }

  private async pump(body: ReadableStream<Uint8Array> | null): Promise<void> {
    if (!body) return this.finish();
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let end = buffer.indexOf('\n\n');
        while (end !== -1) {
          this.parse(buffer.slice(0, end));
          buffer = buffer.slice(end + 2);
          end = buffer.indexOf('\n\n');
        }
      }
    } catch {
      // aborted by close(), or the connection dropped
    }
    this.finish();
  }

  private parse(block: string) {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) this.comments.push(line.slice(1).trim());
      else if (line.startsWith('retry:')) this.retry.push(Number(line.slice(6)));
      else if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trim());
    }
    if (data.length === 0) return;
    const message = { event, data: JSON.parse(data.join('\n')) as unknown };
    if (this.waiting) {
      const resolve = this.waiting;
      this.waiting = null;
      resolve(message);
    } else {
      this.queue.push(message);
    }
  }

  private finish() {
    this.done = true;
    if (this.waiting) {
      this.waiting(null);
      this.waiting = null;
    }
  }

  /** The next message, or null if the stream ended or nothing came within `timeoutMs` */
  next(timeoutMs = 1500): Promise<SseMessage | null> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    if (this.done) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiting = null;
        resolve(null);
      }, timeoutMs);
      this.waiting = (message) => {
        clearTimeout(timer);
        resolve(message);
      };
    });
  }

  /** Reads the next message and fails the test's expectation clearly if it is not what was wanted */
  async expectNext(event: string): Promise<unknown> {
    const message = await this.next();
    if (!message) throw new Error(`expected a "${event}" message, but none came`);
    if (message.event !== event) {
      throw new Error(
        `expected "${event}", got "${message.event}": ${JSON.stringify(message.data)}`,
      );
    }
    return message.data;
  }

  /** True if nothing arrives for `ms` */
  async quietFor(ms = 150): Promise<boolean> {
    return (await this.next(ms)) === null && !this.done;
  }

  get isEnded(): boolean {
    return this.done;
  }

  close(): void {
    this.abort.abort();
  }
}
