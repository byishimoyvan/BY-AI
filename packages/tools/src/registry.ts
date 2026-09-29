import { ToolDefinition, ToolContext } from '@by-ai-lab/shared';
import { PermissionError } from '@by-ai-lab/security';
import { z, ZodTypeAny } from 'zod';

export class ToolRegistry {
  private tools = new Map<string, ToolDefinition>();
  private disabled = new Set<string>();

  register(tool: ToolDefinition) {
    this.tools.set(tool.id, tool);
    return this;
  }

  disable(id: string) {
    this.disabled.add(id);
    return this;
  }

  enable(id: string) {
    this.disabled.delete(id);
    return this;
  }

  isEnabled(id: string): boolean {
    return !this.disabled.has(id);
  }

  unregister(id: string): boolean {
    return this.tools.delete(id);
  }

  get(id: string): ToolDefinition | undefined {
    return this.tools.get(id);
  }

  list(): ToolDefinition[] {
    return Array.from(this.tools.values());
  }

  listByCategory(category: string): ToolDefinition[] {
    return this.list().filter((t) => t.category === category);
  }

  categories(): string[] {
    const set = new Set(this.list().map((t) => t.category));
    return Array.from(set).sort();
  }

  validateInput(toolId: string, input: unknown): unknown {
    const tool = this.get(toolId);
    if (!tool) {
      throw new PermissionError('TOOL_NOT_FOUND', `Tool ${toolId} not found`);
    }
    if (!this.isEnabled(toolId)) {
      throw new PermissionError('TOOL_DISABLED', `Tool ${toolId} is disabled`);
    }
    const schema = tool.inputSchema as ZodTypeAny;
    if (schema) {
      return schema.parse(input);
    }
    return input;
  }

  async execute(toolId: string, input: unknown, context: ToolContext): Promise<unknown> {
    const tool = this.get(toolId);
    if (!tool) {
      throw new PermissionError('TOOL_NOT_FOUND', `Tool ${toolId} not found`);
    }
    if (!this.isEnabled(toolId)) {
      throw new PermissionError('TOOL_DISABLED', `Tool ${toolId} is disabled`);
    }
    const validated = tool.inputSchema ? (tool.inputSchema as z.ZodTypeAny).parse(input) : input;
    const started = Date.now();
    try {
      const result = await tool.executor(validated, context);
      return {
        ...(result ?? {}),
        _meta: { durationMs: Date.now() - started },
      };
    } catch (err) {
      throw err;
    }
  }
}