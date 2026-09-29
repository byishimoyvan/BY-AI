import { describe, it, expect, beforeEach } from 'vitest';
import { ToolRegistry } from './registry';
import { PermissionError } from '@by-ai-lab/security';
import { z } from 'zod';
import type { ToolDefinition } from '@by-ai-lab/shared';

function makeTool(overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    id: 'demo.echo',
    name: 'Echo',
    description: 'returns its input',
    category: 'demo',
    risk: 'SAFE',
    requiredPermissions: ['demo.echo'],
    inputSchema: z.object({ text: z.string() }),
    outputSchema: z.object({ echo: z.string() }),
    async executor(input: unknown) {
      return { echo: (input as { text: string }).text };
    },
    ...overrides,
  };
}

describe('ToolRegistry', () => {
  let registry: ToolRegistry;

  beforeEach(() => {
    registry = new ToolRegistry();
  });

  it('registers, resolves, and lists tools', () => {
    registry.register(makeTool());
    const t = registry.get('demo.echo');
    expect(t?.id).toBe('demo.echo');
    expect(registry.list()).toHaveLength(1);
    expect(registry.categories()).toEqual(['demo']);
  });

  it('lists by category', () => {
    registry.register(makeTool({ id: 'a1', category: 'filesystem', name: 'A' }));
    registry.register(makeTool({ id: 'b1', category: 'project', name: 'B' }));
    const fs = registry.listByCategory('filesystem');
    expect(fs.map((x) => x.id)).toEqual(['a1']);
  });

  it('enables and disables tools', () => {
    registry.register(makeTool());
    expect(registry.isEnabled('demo.echo')).toBe(true);
    registry.disable('demo.echo');
    expect(registry.isEnabled('demo.echo')).toBe(false);
    registry.enable('demo.echo');
    expect(registry.isEnabled('demo.echo')).toBe(true);
  });

  it('unregisters tools', () => {
    registry.register(makeTool());
    expect(registry.unregister('demo.echo')).toBe(true);
    expect(registry.get('demo.echo')).toBeUndefined();
    expect(registry.unregister('missing')).toBe(false);
  });

  it('validates input against the declared schema', () => {
    registry.register(makeTool());
    const out = registry.validateInput('demo.echo', { text: 'hi' });
    expect(out).toEqual({ text: 'hi' });
    expect(() => registry.validateInput('demo.echo', { text: 42 })).toThrow();
  });

  it('throws TOOL_NOT_FOUND for unknown tools', () => {
    expect(() => registry.validateInput('nope', {})).toThrow(PermissionError);
  });

  it('rejects execution of disabled tools', async () => {
    registry.register(makeTool());
    registry.disable('demo.echo');
    await expect(registry.execute('demo.echo', { text: 'x' }, {} as never)).rejects.toThrow(
      PermissionError
    );
  });

  it('executes an enabled tool and reports duration', async () => {
    registry.register(makeTool());
    const result = await registry.execute('demo.echo', { text: 'hi' }, {} as never);
    expect(result).toEqual({ echo: 'hi', _meta: { durationMs: expect.any(Number) } });
  });

  it('executes without a schema (raw passthrough)', async () => {
    registry.register(makeTool({ inputSchema: undefined }));
    const result = await registry.execute('demo.echo', { anything: true }, {} as never);
    expect(result).toEqual({ echo: undefined, _meta: { durationMs: expect.any(Number) } });
  });
});
