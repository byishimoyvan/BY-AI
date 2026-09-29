import { BYAIRuntime } from '@by-ai-lab/runtime';
import { renderDoctor } from '../ui';
import { desktopDoctorChecks } from './desktop';

export async function doctorCommand(runtime: BYAIRuntime): Promise<void> {
  const checks = await runtime.doctor();
  // Desktop runtime checks come from the CLI (which owns the launcher), so the
  // report covers the Electron shell as well as the local runtime.
  const all = [...checks, ...desktopDoctorChecks()];
  console.log(renderDoctor(all));
  const failed = all.some((c) => c.status === 'FAIL');
  if (failed) process.exitCode = 1;
}
