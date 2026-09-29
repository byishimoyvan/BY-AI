import { BYAIRuntime } from '@by-ai-lab/runtime';
import { detectModels, OrchestratorEngine, OllamaAdapter, type DetectedModel } from '@by-ai-lab/orchestrator';
import { routeRequest } from '@by-ai-lab/router';
import { CliUsageError, ParsedArgs, flagString, flagBool } from '../args';

function gigabytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return 'unknown';
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

/**
 * `byai model` — the CLI surface of the managed local AI runtime.
 *
 * Every subcommand reports what a REAL probe returned. The install/pull
 * commands require a real download to finish before they report success, and
 * `test` performs an actual inference round-trip. Nothing here simulates.
 */
export async function modelCommand(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const sub = (args.positional[0] ?? 'status').toLowerCase();
  const rest = args.positional.slice(1);

  switch (sub) {
    case 'status': {
      const status = await runtime.localModelStatus();
      const selected = runtime.selectedLocalModel();
      console.log('BY AI local AI runtime');
      console.log('----------------------');
      console.log(`Server    : ${status.serverRunning ? `RUNNING on ${status.baseUrl} (${status.owner === 'app' ? 'started by BY AI' : 'your own Ollama'})` : 'NOT RUNNING'}`);
      console.log(`Installed : ${status.installed ? `yes (${status.binaryPath ?? 'found'})${status.binaryVersion ? ` v${status.binaryVersion}` : ''}` : 'NO — Ollama is not installed'}`);
      console.log(`Models    : ${status.modelCount === 0 ? 'none installed' : String(status.modelCount)}`);
      for (const m of status.models) {
        const tags: string[] = [];
        if (m.vision) tags.push('vision');
        if (m.embeddings) tags.push('embeddings');
        console.log(`  - ${m.name}  ${gigabytes(m.sizeBytes)}${m.parameterSize ? `  ${m.parameterSize}` : ''}${tags.length ? `  [${tags.join(', ')}]` : ''}`);
      }
      console.log(`Default   : ${selected ?? '(not selected)'}`);
      console.log(`Active    : ${status.selectedModel ?? 'none usable'}`);
      for (const p of status.problems) console.log(`Problem   : ${p}`);
      console.log(`Detail    : ${status.detail}`);
      if (!status.installed) {
        console.log('Next      : byai model install   (downloads the official Ollama runtime, ~1.5 GB, one time)');
      } else if (!status.serverRunning) {
        console.log('Next      : byai model start');
      } else if (status.modelCount === 0) {
        console.log(`Next      : byai model pull ${runtime.modelCatalog()[0]?.name ?? 'qwen2.5:0.5b'}`);
      }
      return;
    }

    case 'catalog': {
      console.log('Models BY AI can download (approximate sizes):');
      for (const entry of runtime.modelCatalog()) {
        const tags: string[] = [];
        if (entry.vision) tags.push('vision');
        if (entry.embeddings) tags.push('embeddings');
        console.log(`  ${entry.name.padEnd(26, ' ')} ${gigabytes(entry.approxBytes).padStart(8)}  ${entry.label}${tags.length ? `  [${tags.join(', ')}]` : ''}`);
        if (entry.note) console.log(`      ${entry.note}`);
      }
      return;
    }

    case 'start': {
      const status = await runtime.localModelStart();
      console.log(status.serverRunning ? `Local AI server is running on ${status.baseUrl}.` : `Could not start the server: ${status.detail}`);
      if (status.lastError) console.log(`Error     : ${status.lastError}`);
      return;
    }

    case 'stop': {
      const status = await runtime.localModelStop();
      console.log(status.serverRunning ? 'A server is still running (the user\'s own Ollama is left alone).' : 'Stopped the BY AI-managed local AI server.');
      return;
    }

    case 'install': {
      console.log('Downloading the Ollama runtime (~1.5 GB). This happens once.');
      const { removedInstaller } = await runtime.localModelInstall((p) => {
        if (p.totalBytes) {
          process.stdout.write(`\r  ${Math.round(((p.receivedBytes ?? 0) / p.totalBytes) * 100)}% of ${gigabytes(p.totalBytes)}   `);
        } else if (p.receivedBytes) {
          process.stdout.write(`\r  ${gigabytes(p.receivedBytes)} downloaded   `);
        }
      });
      process.stdout.write('\n');
      const status = await runtime.localModelStatus();
      if (status.installed) {
        console.log(`Ollama installed at ${status.binaryPath}${status.binaryVersion ? ` (v${status.binaryVersion})` : ''}.`);
        if (removedInstaller) console.log('The installer download was deleted after installing.');
        console.log('Next: byai model start, then byai model pull <model> (see: byai model catalog).');
      } else {
        console.log(`The runtime is still not detected after installing: ${status.detail}`);
        console.log('Install Ollama manually from https://ollama.com and run `byai model status` again.');
        process.exitCode = 1;
      }
      return;
    }

    case 'pull': {
      const model = rest[0] ?? flagString(args, 'model') ?? '';
      if (!model) throw new CliUsageError('pull requires a model name: byai model pull qwen2.5:0.5b (see: byai model catalog)');
      const catalog = runtime.modelCatalog().find((c) => c.name.toLowerCase() === model.toLowerCase());
      const disk = await runtime.diskSpaceForModelDownload();
      if (catalog) {
        console.log(`Model          : ${catalog.name}`);
        console.log(`Approx. size   : ${gigabytes(catalog.approxBytes)}`);
        console.log(`Available disk : ${disk.availableBytes !== undefined ? gigabytes(disk.availableBytes) : 'unknown'} (${disk.detail})`);
        if (disk.availableBytes !== undefined && disk.availableBytes < catalog.approxBytes * 1.1) {
          console.log('NOT ENOUGH DISK SPACE for this model. Free space first or pick a smaller model.');
          process.exitCode = 1;
          return;
        }
      }
      console.log(`Pulling ${model}. Progress comes from Ollama itself.`);
      const result = await runtime.localModelPull(model, (p) => {
        if (p.percent !== undefined) process.stdout.write(`\r  ${p.status}: ${Math.round(p.percent)}%   `);
        else process.stdout.write(`\r  ${p.status}   `);
      });
      process.stdout.write('\n');
      if (result.appeared) {
        console.log(`${model} is installed and listed by the runtime.`);
        if (!runtime.selectedLocalModel()) {
          const sel = await runtime.selectLocalModel(model);
          console.log(sel.detail);
        }
      } else {
        console.log('The pull command finished but the runtime does not list the model yet. Run `byai model status` to re-check.');
      }
      return;
    }

    case 'remove': {
      const model = rest[0] ?? '';
      if (!model) throw new CliUsageError('remove requires a model name: byai model remove <name>');
      const selected = runtime.selectedLocalModel();
      if (selected && selected.toLowerCase() === model.toLowerCase()) {
        throw new CliUsageError(`${model} is the default local model. Select another model first: byai model select <other>`);
      }
      const status = await runtime.localModelStatus();
      const entry = status.models.find((m) => m.name.toLowerCase() === model.toLowerCase());
      if (entry) {
        console.log(`Removing ${model} (${gigabytes(entry.sizeBytes)}) — this frees disk space and cannot be undone.`);
      }
      await runtime.localModelRemove(model);
      console.log(`Model ${model} removed (if it was installed).`);
      return;
    }

    case 'select': {
      const model = rest[0] ?? '';
      if (!model) throw new CliUsageError('select requires a model name: byai model select <name>');
      const result = await runtime.selectLocalModel(model);
      console.log(result.detail);
      if (!result.ok) process.exitCode = 1;
      return;
    }

    case 'test': {
      console.log('Running a REAL local inference test...');
      const result = await runtime.localModelInferenceTest();
      console.log(`Model    : ${result.model ?? '(none)'}`);
      console.log(`Response : ${result.response || '(empty)'}`);
      console.log(`Result   : ${result.ok ? 'OK — the local model really answered.' : 'FAIL'}`);
      console.log(`Detail   : ${result.detail}`);
      if (!result.ok) process.exitCode = 1;
      return;
    }

    case 'use': {
      const model = rest[0] ?? '';
      if (!model) throw new CliUsageError('use requires a model name: byai model use <name>');
      return modelCommand(runtime, { ...args, positional: ['select', model] });
    }

    // AI MODELS registry view (the spec's `ai models list/status`).
    case 'models':
    case 'list':
    case 'ai-models': {
      const { engine, status } = await cliEngine(runtime);
      console.log('BY AI local model registry');
      console.log('--------------------------');
      console.log(`Server    : ${status.serverRunning ? `RUNNING on ${status.baseUrl}` : 'NOT RUNNING'}`);
      for (const p of engine.registry.profiles) {
        const state = p.reachable ? 'READY' : 'NOT READY';
        const tags: string[] = [];
        if (p.vision) tags.push('vision');
        if (p.embeddings) tags.push('embeddings');
        if (p.coding) tags.push('code');
        if (p.reasoningClass) tags.push('reason');
        console.log(`  ${p.displayName.padEnd(24)} ${state.padEnd(9)} ${p.modelName}${tags.length ? `  [${tags.join(',')}]` : ''}${p.estimatedMemoryGB ? `  ~${p.estimatedMemoryGB} GB` : ''}`);
      }
      if (engine.registry.totalCount === 0) console.log('  (no models detected)');
      return;
    }

    case 'roles': {
      const { engine } = await cliEngine(runtime);
      console.log('BY AI model roles (Advanced Diagnostics)');
      console.log('------------------------------------------');
      for (const p of engine.registry.profiles) {
        console.log(`  ${p.modelName.padEnd(24)} ${p.role.padEnd(9)} ${p.reachable ? 'READY' : 'NOT READY'}   fallback → ${p.fallbackOrder.slice(0, 3).join(', ') || 'none'}`);
      }
      return;
    }

    case 'health': {
      const { engine } = await cliEngine(runtime);
      console.log('BY AI model health (cached; background checks only)');
      console.log('-----------------------------------------------------');
      for (const r of engine.health.list()) {
        const latency = r.averageLatencyMs === null ? 'n/a' : `${r.averageLatencyMs} ms`;
        console.log(`  ${r.model.padEnd(24)} reach=${String(r.reachable).padEnd(5)} fail=${r.failureCount} succ=${r.successCount} avg=${latency}`);
      }
      console.log('Health is cached; it never pings every model on every request.');
      return;
    }

    // `ai router status` — verify the fast local path still skips models.
    case 'router':
    case 'router-status': {
      const samples = ['What time is it?', "What's today's date?", '25 + 75', '20% of 500', 'Hello'];
      console.log('BY AI request router — fast local path regression check');
      console.log('--------------------------------------------------------');
      for (const s of samples) {
        const r = routeRequest({ text: s });
        const noModel = r.category === 'FAST_LOCAL';
        console.log(`  ${s.padEnd(26)} → ${r.category.padEnd(12)} ${r.reason}${noModel ? '  (NO MODEL)' : ''}`);
      }
      return;
    }

    case 'bench': {
      // Optional benchmark — only when requested, only with a real running model.
      const status = await runtime.localModelStatus();
      if (!status.serverRunning || !status.selectedModel) {
        console.log('Model benchmark skipped: no running model. Start the server and pull a model first.');
        console.log('  byai model start');
        console.log('  byai model pull qwen3:0.6b   (small general)');
        console.log('  byai model select qwen3:0.6b');
        return;
      }
      console.log('Benchmarking a REAL local inference round-trip (one where-is model)...');
      const t0 = performance.now();
      const result = await runtime.localModelInferenceTest(60_000);
      const ms = Math.round(performance.now() - t0);
      console.log(`Model     : ${result.model ?? '(none)'}`);
      console.log(`Latency   : ${ms} ms total round-trip`);
      console.log(`Result    : ${result.ok ? 'OK' : 'FAIL'}  ${result.detail}`);
      console.log('(warm-cache numbers; first load is slower. Run again for a steadier sample.)');
      if (!result.ok) process.exitCode = 1;
      return;
    }

    // Phase 74: the multi-model orchestrator. Inspect (default) shows the FULL
    // decision chain — classification, selection, plan — with zero model cost.
    // `--run` executes the pipeline against the real local Ollama.
    case 'orchestrate': {
      const text = rest.join(' ').trim() || flagString(args, 'request') || '';
      const runFlag = flagBool(args, 'run') || flagBool(args, 'exec');
      const { engine, status, baseUrl } = await cliEngine(runtime);
      const shownText = text || 'Explain how a database index works';
      const category = routeRequest({ text: shownText }).category;

      const { profile, plan, provenance } = await engine.inspect(
        { text: shownText, category: asTaskCategory(category), attachments: [], conversationContext: [] },
        { preferredModel: runtime.selectedLocalModel() }
      );

      console.log('BY AI orchestrator');
      console.log('------------------');
      for (const p of status.problems) console.log(`Problem   : ${p}`);
      console.log(`Server    : ${status.serverRunning ? `RUNNING on ${status.baseUrl}` : 'NOT RUNNING'}`);
      console.log(`Request   : ${JSON.stringify(shownText.slice(0, 80))}`);
      console.log(`Category  : ${category}`);
      console.log(`Task      : ${profile.taskType}  (complexity ${profile.complexity})`);
      const caps: string[] = [];
      if (profile.requiresVision) caps.push('vision');
      if (profile.requiresCoding) caps.push('coding');
      if (profile.requiresReasoning) caps.push('reasoning');
      if (profile.requiresEmbeddings) caps.push('embeddings');
      console.log(`Needs     : ${caps.length ? caps.join(', ') : 'general only'}`);

      if (plan.steps.length === 0) {
        console.log(`Decision  : NO MODEL — ${plan.noneReason ?? 'nothing compatible'}`);
        console.log('Order     : Fast local paths still answer; this request needs a model BY AI does not have.');
        return;
      }
      for (const step of plan.steps) {
        console.log(`  ${step.role.padEnd(10)} ${step.model}`);
      }
      if (plan.embeddingModel) console.log(`  EMBEDDER  ${plan.embeddingModel}  (for knowledge retrieval)`);
      console.log(`Strategy  : ${plan.deEscalated ? 'de-escalated to a fast model' : 'capability-aware plan'}`);
      console.log('Why:');
      for (const step of provenance) {
        console.log(`  ${step.step.padEnd(18, ' ')} ${step.detail}`);
      }

      if (runFlag) {
        if (!status.serverRunning || plan.steps.length === 0) {
          console.log('\n--run skipped: no running server / no usable plan.');
          return;
        }
        console.log('\nExecuting a REAL pipeline run (--run)...');
        const adapter = new OllamaAdapter(baseUrl);
        const result = await engine.run(
          { text: shownText, category: asTaskCategory(category), attachments: [], conversationContext: [] },
          {
            preferredModel: runtime.selectedLocalModel(),
            generate: async (model, prompt, opts) => {
              const out = await adapter.generate({ model, system: '', user: prompt, timeoutMs: opts.timeoutMs, signal: opts.signal, onDelta: opts.onDelta });
              return { model: out.model, text: out.text, timeMs: out.timeMs, cancelled: out.cancelled, timedOut: out.timedOut, error: out.error };
            },
          }
        );
        console.log(`Result    : ${result.status.toUpperCase()}`);
        if (result.answer) console.log(`Answer    : ${result.answer.slice(0, 400)}`);
        if (result.userNotice) console.log(`Notice    : ${result.userNotice}`);
        for (const a of result.attempts) {
          console.log(`  attempt  : ${a.model} (${a.role}) → ${a.evaluation.confidence}`);
        }
      }
      return;
    }

    default:
      throw new CliUsageError(`Unknown model subcommand: ${sub}. Use: status | catalog | install | start | stop | pull <model> | remove <model> | select <model> | use <model> | test | models | roles | health | router | bench | orchestrate`);
  }
}

/** APP_COMMAND is a LOCAL handler route (help, project list, ...) — never a model. */
function asTaskCategory(category: import('@by-ai-lab/router').RequestCategory): import('@by-ai-lab/orchestrator').TaskCategory {
  return category === 'APP_COMMAND' ? 'FAST_LOCAL' : category;
}

/** Builds one engine wired to the runtime's REAL probes (no simulation). */
async function cliEngine(runtime: BYAIRuntime): Promise<{
  engine: OrchestratorEngine;
  status: import('@by-ai-lab/runtime').LocalModelStatus;
  baseUrl: string;
}> {
  const status = await runtime.localModelStatus();
  const catalog = runtime.modelCatalog();
  const detected: DetectedModel[] = (await detectModels({
    ollama: async () => ({
      serverRunning: status.serverRunning,
      models: status.models.map((m) => ({
        name: m.name,
        sizeBytes: m.sizeBytes,
        parameterSize: m.parameterSize,
        vision: m.vision,
        embeddings: m.embeddings,
      })),
    }),
    catalog: (name) => {
      const entry = catalog.find((c) => c.name.toLowerCase() === name.toLowerCase());
      return entry ? { vision: entry.vision ?? false, embeddings: entry.embeddings ?? false } : undefined;
    },
    selected: () => runtime.selectedLocalModel(),
  })).models;
  const engine = new OrchestratorEngine({ detected });
  return { engine, status, baseUrl: status.baseUrl || 'http://127.0.0.1:11434' };
}
