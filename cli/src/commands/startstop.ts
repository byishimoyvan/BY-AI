import { daemonInfo, daemonRunning, startDaemon, stopDaemon } from '../daemon';

export async function startCommand(): Promise<void> {
  const result = startDaemon();
  if (!result.ok || !result.info) {
    console.error(result.reason ?? 'Failed to start the runtime daemon.');
    process.exitCode = 1;
    return;
  }
  console.log(`Local runtime started (pid ${result.info.pid}).`);
  console.log('  Scheduled jobs will run in the background.');
  console.log('  Stop it with: byai stop');
}

export async function stopCommand(): Promise<void> {
  const result = stopDaemon();
  if (!result.ok) {
    console.error(result.reason ?? 'Failed to stop the runtime daemon.');
    process.exitCode = 1;
    return;
  }
  console.log('Local runtime daemon stopped.');
}

export function daemonStatus(): string {
  const info = daemonInfo();
  if (!info || !daemonRunning()) return 'Local runtime daemon: NOT RUNNING';
  return `Local runtime daemon: RUNNING (pid ${info.pid}, started ${info.startedAt})`;
}