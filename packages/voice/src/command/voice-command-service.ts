import { VoiceCommand } from '../types';

/**
 * VoiceCommandService maps a transcript to intents. It NEVER grants anything:
 * every action still flows through the runtime's existing
 * PermissionService/ApprovalService pipeline (SAFE / APPROVAL_REQUIRED /
 * BLOCKED risk classes). Knowledge can inform a request but never grants
 * permissions. Parsing is rule-based and conservative — an unrecognized
 * utterance yields an empty intent list (no guessed commands).
 */
export class VoiceCommandService {
  private matchers: { re: RegExp; intent: string; action: (m: RegExpMatchArray) => { type: string; payload: Record<string, unknown> } }[] = [
    {
      re: /create(?: a| an)? project(?: called)? (.+)/i,
      intent: 'create_project',
      action: (m) => ({ type: 'project.create', payload: { name: m[1].trim() } }),
    },
    {
      re: /run tests(?: in)? (.+)/i,
      intent: 'run_tests',
      action: (m) => ({ type: 'terminal.execute', payload: { command: 'npm test', cwd: m[1].trim() } }),
    },
    {
      re: /\b(approve|yes|confirm)\b/i,
      intent: 'approve',
      action: () => ({ type: 'approval.approve', payload: {} }),
    },
    {
      re: /\b(reject|no|deny|cancel)\b/i,
      intent: 'reject',
      action: () => ({ type: 'approval.reject', payload: {} }),
    },
    {
      re: /list (?:my )?projects/i,
      intent: 'list_projects',
      action: () => ({ type: 'project.list', payload: {} }),
    },
    {
      re: /remember this:? (.+)/i,
      intent: 'remember',
      action: (m) => ({ type: 'memory.save', payload: { content: m[1].trim() } }),
    },
    {
      re: /check security/i,
      intent: 'security_status',
      action: () => ({ type: 'security.status', payload: {} }),
    },
  ];

  classify(transcript: string): VoiceCommand {
    const trimmed = transcript.trim();
    for (const m of this.matchers) {
      const hit = trimmed.match(m.re);
      if (hit) {
        return {
          intent: m.intent,
          confidence: 0.8,
          raw: trimmed,
          actions: [m.action(hit)],
        };
      }
    }
    return { intent: 'unknown', confidence: 0, raw: trimmed, actions: [] };
  }
}