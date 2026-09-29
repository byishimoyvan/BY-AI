import { describe, it, expect } from 'vitest';
import { detectModels } from '../src/detect';

describe('orchestrator detection: honest reachability', () => {
  it('marks server-running models reachable and copies unknown capabilities honestly', async () => {
    const result = await detectModels({
      ollama: async () => ({
        serverRunning: true,
        models: [
          { name: 'qwen2.5:0.5b', sizeBytes: 402_653_184 },
          { name: 'llama3.2:3b', sizeBytes: 2_199_023_255_552, vision: true },
        ],
      }),
    });
    expect(result.serverRunning).toBe(true);
    expect(result.problems).toEqual([]);
    expect(result.models).toHaveLength(2);
    const visionOne = result.models.find((m) => m.name === 'llama3.2:3b');
    expect(visionOne?.reachable).toBe(true);
    expect(visionOne?.capabilities.vision).toBe(true);
    const plain = result.models.find((m) => m.name === 'qwen2.5:0.5b');
    expect(plain?.capabilities.vision).toBe(false);
    expect(plain?.capabilities.embeddings).toBe(false);
  });

  it('reports installed-but-stopped models as not reachable, never "ready"', async () => {
    const result = await detectModels({
      ollama: async () => ({
        serverRunning: false,
        models: [{ name: 'qwen2.5:0.5b' }],
      }),
    });
    expect(result.serverRunning).toBe(false);
    expect(result.models[0].reachable).toBe(false);
    expect(result.models[0].detail).toContain('not running');
    expect(result.problems.join()).toContain('server is not running');
  });

  it('a throwing probe produces zero models and a recorded problem', async () => {
    const result = await detectModels({
      ollama: async () => {
        throw new Error('connection refused');
      },
    });
    expect(result.models).toEqual([]);
    expect(result.problems.join()).toContain('connection refused');
    expect(result.serverRunning).toBe(false);
  });

  it('a running server with no models is reported as a problem', async () => {
    const result = await detectModels({ ollama: async () => ({ serverRunning: true, models: [] }) });
    expect(result.models).toEqual([]);
    expect(result.problems.join()).toContain('reports no models');
  });
});