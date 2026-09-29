import { AgentEvent } from './types';

export type AgentEventHandler = (event: AgentEvent) => void | Promise<void>;

export class AgentEvents {
  private handlers: AgentEventHandler[] = [];
  private buffer: AgentEvent[] = [];

  constructor(private bufferEvents = true) {}

  on(handler: AgentEventHandler) {
    this.handlers.push(handler);
  }

  async emit(event: AgentEvent) {
    if (this.bufferEvents) this.buffer.push(event);
    for (const handler of this.handlers) {
      await handler(event);
    }
  }

  async flush(onFlush: (event: AgentEvent) => void | Promise<void>) {
    for (const event of this.buffer) {
      await onFlush(event);
    }
    this.buffer = [];
  }

  clear() {
    this.buffer = [];
  }
}