import { StatusComponent, RuntimeStatusReport, ComponentState } from '@by-ai-lab/runtime';
import { DoctorCheck } from '@by-ai-lab/runtime';

const STATE_ICON: Record<ComponentState | string, string> = {
  ONLINE: 'ONLINE',
  OFFLINE: 'OFFLINE',
  'NOT CONFIGURED': 'NOT CFG',
  IDLE: 'IDLE',
  RUNNING: 'RUNNING',
  STOPPED: 'STOPPED',
};

function pad(value: string | number, width: number): string {
  const s = String(value);
  return s.length >= width ? s : s + ' '.repeat(width - s.length);
}

export function box(title: string, lines: string[]): string {
  const width = Math.max(title.length, ...lines.map((l) => l.length)) + 4;
  const bar = '='.repeat(width);
  const out = [
    bar,
    `  ${title}`,
    bar,
    ...lines.map((l) => `  ${l}`),
    bar,
  ];
  return out.join('\n');
}

export function renderStatus(report: RuntimeStatusReport): string {
  const lines = [
    `Generated: ${report.generatedAt}`,
    '',
    'BY AI status',
    '------------',
    ...report.components.map((c) => renderComponent(c)),
  ];

  if (report.tasks.running || report.tasks.completed) {
    lines.push('', 'Tasks');
    lines.push(`  running: ${report.tasks.running}   completed: ${report.tasks.completed}`);
  }

  if (report.radar.length) {
    lines.push('', 'Radar');
    report.radar.forEach((r, i) => lines.push(`  ${i + 1}. ${r}`));
  }

  return lines.join('\n');
}

function renderComponent(c: StatusComponent): string {
  const icon = STATE_ICON[c.state] ?? c.state;
  return `  ${pad(icon, 10)} | ${pad(c.label, 22)} | ${c.detail}`;
}

export function renderDoctor(checks: DoctorCheck[]): string {
  const lines = ['BY AI doctor', '-----------'];
  for (const check of checks) {
    const mark = check.status === 'OK' ? 'OK  ' : check.status === 'WARN' ? 'WARN' : 'FAIL';
    lines.push(`  ${pad(mark, 5)}| ${check.label}: ${check.detail}`);
    if (check.output) lines.push(`             ${check.output}`);
  }
  return lines.join('\n');
}

export function renderTable(header: string[], rows: string[][], maxWidth = 90): string {
  const widths = header.map((h, i) =>
    Math.min(maxWidth, Math.max(h.length, ...rows.map((r) => r[i]?.length ?? 0)))
  );
  const fmt = (row: string[]) =>
    row.map((cell, i) => pad(cell, widths[i])).join('  ').trimEnd();
  return [fmt(header), widths.map((w) => '-'.repeat(w)).join('  '), ...rows.map(fmt)].join('\n');
}

export function titleScreen(): string {
  return box('BY AI LAB', [
    'Local AI agent runtime + CLI',
    'Status, doctor, projects, scheduler, devices, security,',
    'controlled terminal and installed BY AI agents.',
    '',
    'Type `byai help` for commands.',
  ]);
}

export function helpText(): string {
  return `BY AI local CLI

Usage
  byai <command> [args]

Commands
  status                 Show the local runtime status
  model                  Local AI (Ollama) runtime and models:
                         status | catalog | install | start | stop
                         | pull <model> | remove <model> | select <model> | use <model> | test
                         | models | roles | health | router | bench
                         | orchestrate [<text>]  (Phase 74 orchestrator plan; --run executes)
  doctor                 Check the local environment (tools, config, ports, knowledge, memory, desktop)
  desktop                Launch the BY AI Windows desktop app (Electron).
                         --wait keep the terminal attached | --rebuild rebuild first
                         --send "<goal>" demo/kiosk: send this prompt on start
                         --dev developer build | 'desktop check' verifies without launching
  config                 Show redacted configuration | config privacy | show data rules
  approvals              list | approve <id> | reject <id> | cancel <id>
  project                list | create <name> [--description D] [--template node]
                         | index <dir> [--collection C] | inspect <name> | test <name> | build <name>
  schedule               list | add --name N --interval SEC [--command C] [--task command|inspect|report]
                         | enable <id> | disable <id> | remove <id> | run <id>
  devices                list | pair --name N --host H | unpair <id> | agent [--on|--off]
  mobile                 status | build | instructions | pair | devices — Android companion
  pair                   Create a single-use pairing code for a new phone
  security               scan | alerts [--clear] | investigate <target>
  devserver              list | start <project> [--port N] | stop <id> | logs <id> [--lines N]
  processes              list BY AI-owned processes | stop <pid> (BY AI-owned only)
  tools                  List the registered agent tools (id, risk, category)
  learn                  Learn from <file> | dir <folder> | <https-url> [--collection C] [--background]
  teach                  Store long-term memory interactively:
                         teach <key> "<value>" [--category C] [--confidence H|M|L] [--importance 1-10]
                         [--project P] [--expire Nd|Nh|Nw]
  knowledge              list | status | collections | search <q> | inspect <name|id>
                         | remove <name> | refresh <name|id> | rebuild
  memory                 list | search <q> | inspect <key> | forget <key> | stats | clear [category]
  tasks                  list | show <id> | trace | recover | background
  agent                  status | tools | run "<request>" | dry-run "<request>" | history | undo <id>
  terminal               Interactive controlled terminal (commands require approval)
  ask                    ask "<goal>" [--mode GENERAL|DEVELOPER|DEBUGGER|RESEARCHER|SECURITY]
  run                    Same as ask; use --background "<goal>" to queue a detached job
  shell, chat            Interactive BY AI shell
  start                  Start the local runtime as a background daemon
  stop                   Stop the running local runtime daemon
  help                   Show this help
  version                Show version information

Examples
  byai status
  byai model status
  byai model install
  byai model pull qwen2.5:0.5b
  byai model test
  byai model orchestrate "explain the AI concierge"
  byai doctor
  byai desktop
  byai project create hello-by --template node
  byai project test hello-by
  byai learn ./README.md
  byai learn dir ./test-knowledge --collection docs
  byai learn https://example.com/api-docs
  byai project index C:\\dev\\myapp
  byai teach "deploy cadence" "every Friday" --category WORKFLOW --confidence HIGH
  byai knowledge search "how do I deploy" --limit 5
  byai memory stats
  byai config privacy
  byai schedule add --name checks --interval 60 --command "git status"
  byai devices pair --name laptop2 --host 192.168.1.50
  byai security scan
  byai devserver start hello-by --port 3210
  byai tools
  byai tasks
  byai terminal
  byai ask "Review the workspace and suggest improvements"
  byai run --background "build and test"
  byai shell
`;
}