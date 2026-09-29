export interface MemoryEntry {
  category: string;
  key: string;
  value: unknown;
}

export class AgentMemory {
  private entries: Map<string, MemoryEntry> = new Map();

  set(category: string, key: string, value: unknown) {
    this.entries.set(`${category}:${key}`, { category, key, value });
  }

  get(category: string, key: string): unknown | undefined {
    return this.entries.get(`${category}:${key}`)?.value;
  }

  forCategory(category: string): MemoryEntry[] {
    return Array.from(this.entries.values()).filter((e) => e.category === category);
  }

  all(): MemoryEntry[] {
    return Array.from(this.entries.values());
  }
}

export class AgentSessionMemory {
  static recentDecisions(memory: AgentMemory): string {
    const decisions = memory.forCategory('DECISION');
    return decisions.map((d) => `- ${d.key}: ${JSON.stringify(d.value)}`).join('\n');
  }
}