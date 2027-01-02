import { vi } from 'vitest';

type Handler = (event: MessageEvent | Event) => void;

/** A stand-in for the browser's EventSource that a test controls: it decides what the "server" says. */
export class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static get last(): FakeEventSource {
    const last = FakeEventSource.instances.at(-1);
    if (!last) throw new Error('no EventSource was opened');
    return last;
  }
  /** Every address opened so far */
  static get urls(): string[] {
    return FakeEventSource.instances.map((i) => i.url);
  }

  closed = false;
  onerror: ((event: Event) => void) | null = null;
  private readonly handlers = new Map<string, Handler[]>();

  constructor(
    readonly url: string,
    readonly options?: { withCredentials?: boolean },
  ) {
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, handler: Handler) {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), handler]);
  }
  close() {
    this.closed = true;
  }

  /** The server sends a named event */
  emit(type: string, data: unknown = {}) {
    if (this.closed) return;
    const event = new MessageEvent(type, { data: JSON.stringify(data) });
    for (const handler of this.handlers.get(type) ?? []) handler(event);
  }
  /** The connection breaks */
  fail() {
    this.onerror?.(new Event('error'));
  }

  static install() {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
  }
}
