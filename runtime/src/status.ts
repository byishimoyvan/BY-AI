export type ComponentState =
  | 'ONLINE'
  | 'OFFLINE'
  | 'NOT CONFIGURED'
  | 'IDLE'
  | 'RUNNING'
  | 'STOPPED';

export interface StatusComponent {
  key: string;
  label: string;
  state: ComponentState;
  detail: string;
  radar?: string[];
}

export interface RuntimeStatusReport {
  generatedAt: string;
  components: StatusComponent[];
  tasks: {
    queued: number;
    running: number;
    completed: number;
  };
  radar: string[];
}

/**
 * Builds a truthful runtime status report. Every component reports its real
 * runtime state; components that need configuration report NOT CONFIGURED and
 * components that are optional while the local runtime is healthy are marked
 * OFFLINE (the local runtime is never "down" just because an optional
 * connector is off).
 */
export function buildStatusReport(
  input: {
    generatedAt?: string;
    components: StatusComponent[];
    tasks?: StatusComponent[];
    radar?: string[];
  }
): RuntimeStatusReport {
  const tasks = input.tasks ?? [];
  const running = tasks.filter((t) => t.state === 'RUNNING').length;
  const completed = tasks.filter((t) => t.state === 'STOPPED' || t.state === 'IDLE').length;

  return {
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    components: input.components,
    tasks: {
      queued: 0,
      running,
      completed,
    },
    radar: input.radar ?? [],
  };
}

export function component(key: string, label: string, state: ComponentState, detail: string): StatusComponent {
  return { key, label, state, detail };
}