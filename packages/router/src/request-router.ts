/**
 * RequestRouter - classifies a user message BEFORE any expensive system starts.
 *
 * The single most important rule in this file: the router must be CONSERVATIVE.
 * Anything it does not confidently recognise as a local or specialist request
 * becomes NORMAL_AI and is handed to the model. Over-routing a real question
 * into the wrong subsystem is worse than sending a trivial question to the model,
 * so every branch below is narrow and explicit.
 *
 * The router performs NO I/O: no model call, no knowledge search, no security
 * scan, no device lookup, no relay request, no filesystem scan. It is pure text
 * classification so it can be trusted to be fast and to be unit tested.
 */

import {
  FastResult,
  tryHandleCalculation,
  tryHandleConversion,
  tryHandleDefinition,
  tryHandleFarewell,
  tryHandleGreeting,
  tryHandlePercent,
} from './local-handlers';
import { handleDay, handleDate, handleRelativeDate, handleTime, handleTimeInZone } from './local-handlers';
import { readClock } from './time-service';
import { tryEvaluate } from './safe-math';

export type RequestCategory =
  | 'FAST_LOCAL'
  | 'NORMAL_AI'
  | 'KNOWLEDGE'
  | 'WEB_RESEARCH'
  | 'SECURITY'
  | 'CODE'
  | 'PROJECT'
  | 'DEVICE'
  | 'VOICE'
  | 'REMOTE_ACTION'
  | 'FILE_OPERATION'
  | 'COMPLEX_AGENT'
  | 'APP_COMMAND';

/** What a FAST_LOCAL request is actually asking for. */
export type FastKind =
  | 'TIME'
  | 'DATE'
  | 'DAY'
  | 'RELATIVE_DATE'
  | 'TIME_IN_ZONE'
  | 'CALCULATOR'
  | 'GREETING'
  | 'FAREWELL'
  | 'CONVERSION'
  | 'DEFINITION';

export type Priority = 'P0' | 'P1' | 'P2' | 'P3' | 'P4' | 'P5';

export interface RouteRequest {
  text: string;
  /** True when the user attached one or more files to this message. */
  hasAttachment?: boolean;
  /** True when the request arrived through speech rather than the keyboard. */
  voice?: boolean;
  /** Attachment kinds detected by the upload system. */
  attachmentKinds?: string[];
  /** The current user-selected mode, if any. */
  mode?: string;
  /** Explicit user override, e.g. "use DeepSeek". */
  preferredModel?: string;
}

export interface RouteDecision {
  category: RequestCategory;
  priority: Priority;
  reason: string;
  /** Populated only for FAST_LOCAL: the exact local operation to run. */
  fastKind?: FastKind;
  /** Human-readable subsystem hint, diagnostics only. */
  target?: string;
  /** Internal request id. Never rendered in normal chat. */
  requestId: string;
  /** True when the agent planner must be skipped entirely. */
  skipPlanner: boolean;
}

// --------------------------------------------------------------- phrase tables
//
// Design rule: these patterns are deliberately ANCHORED and NARROW. A loose
// pattern here would steal a real question from the model, which is a much worse
// failure than a trivial question reaching the model. Anything that does not
// match cleanly falls through to NORMAL_AI.

/** Shared trailing filler: "…is it?", "…is today?", "…right now please?". */
const TAIL = String.raw`\s*(?:is\s+(?:it|today)\s*)?(?:today'?s?|right\s+now|now|at\s+the\s+moment)?\s*(?:please|pls)?\s*[?.!]*\s*$`;
/** Shared leading filler: "what is", "what's", "what", "could you tell me". */
const LEAD = String.raw`^\s*(?:(?:what(?:'s|\s+is)?|which|whats|tell\s+me|can\s+you\s+tell\s+me|give\s+me)\s+)?(?:today'?s?\s+|the\s+|current\s+|local\s+|system\s+)*`;

/** Loose time mention, used only to detect "in <zone>" phrasing. */
const TIME_RE = /\btime\b/i;
const TIME_ONLY_RE = new RegExp(String.raw`${LEAD}time${TAIL}`, 'i');
const DATE_RE = /\bdate\b/i;
const DATE_ONLY_RE = new RegExp(String.raw`${LEAD}date${TAIL}`, 'i');
const DAY_RE = new RegExp(String.raw`${LEAD}(?:day|weekday)(?:\s+of\s+the\s+week)?${TAIL}`, 'i');
const YEAR_RE = new RegExp(String.raw`${LEAD}year${TAIL}`, 'i');
const RELATIVE_DATE_RE = new RegExp(
  String.raw`${LEAD}date\s+(?:of\s+|for\s+)?(tomorrow|yesterday|today)${TAIL}`,
  'i'
);

/** "what time is it in London" - the zone capture is a short free-text word list. */
const TIME_IN_ZONE_RE = new RegExp(
  String.raw`${LEAD}time\s+(?:in|at)\s+([a-z\s]{2,32}?)\s*[?.!]*\s*$`,
  'i'
);
const TIME_HERE_RE = /\btime\s+(?:here|at home|locally|around here)\b/i;

const PERCENT_RE = /(-?\d+(?:\.\d+)?)\s*(?:%|percent)\s*(?:of|from|out of)\s*(-?\d+(?:\.\d+)?)/i;
const CONVERSION_RE = /\b(convert|how many)\b[^.?!]{0,40}?\b(-?\d+(?:\.\d+)?)\s*([a-zA-Z]+)\s*(?:in)?to\s*([a-zA-Z]+)/i;
/** A bare arithmetic expression: "2 + 2", "10*5", "2^8", "sqrt(144)". */
const EXPR_CHARS = '[-+(*\\d\\s.,%^\\/a-z]';
const BARE_EXPRESSION_RE = new RegExp(
  `^\\s*(?:what(?:'s| is)?\\s*|calculate\\s+|compute\\s+|solve\\s+|evaluate\\s+)?${EXPR_CHARS}*(?:\\+|-|\\*|×|÷|\\/|\\^|%|sqrt\\(|pi\\b)${EXPR_CHARS}*\\??\\s*$`,
  'i'
);

/**
 * Security vocabulary. Plurals are spelled out because a trailing \b after a
 * bare stem ("threat\b") silently fails to match "threats".
 */
const SECURITY_RE =
  /\b(security|firewalls?|suspicious\w*|threats?|malware|viruses?|virus|ransomware|breaches|breach|intrusions?|exfiltrat\w*|phishing|brute[- ]force|vulnerabilit\w+|cve|open\s+ports?|listening\s+ports?|network\s+connections?|malicious\w*|backdoors?|rootkits?|spyware|adware|keyloggers?)\b/i;
const SECURITY_SCAN_RE =
  /^\s*(?:please\s+)?(?:check|scan|audit|analy[sz]e|investigate|run|show|list|find)\b[^.?!]{0,40}\b(?:my|this|the)\b[^.?!]{0,30}\b(pc|computer|machine|system|firewall|security|network|ports?|processes?|logins?|activity|threats?)\b/i;
/** "are there any threats", "is my system safe" - a question ABOUT this machine. */
const SECURITY_QUESTION_RE =
  /\b(security|firewall|suspicious\w*|threats?|malware|viruses?|malicious\w*|open\s+ports?|network\s+connections?|processes?|running\s+processes|login\s+attempts|alerts?|incidents?)\b/i;

const DEVICE_RE =
  /\b(pair|unpair|unlink)\b[^.?!]{0,20}\b(phone|device|android|iphone|mobile|tablet)\b|\b(phone|android|iphone|device)\b[^.?!]{0,20}\b(pair|pairing|connected?|status)\b/i;
const PAIRING_RE = /^\s*(?:please\s+)?(?:pair|connect|link)\b[^.?!]{0,30}\b(?:my\s+)?(phone|device|android|iphone|mobile|tablet)?\s*\??$/i;

const FILE_OP_RE = /\b(send|share|transfer|export|copy|move|download|upload|save|attach|print)\b[^.?!]{0,30}\b(file|files|document|documents|photo|photos|picture|pictures|pdf|image|attachment|folder|directory)\b/i;
const REMOTE_ACTION_RE = /\b(remotely|on my phone|from my phone|on the phone|restart|reboot|shutdown|power off|sleep)\b[^.?!]{0,20}\b(computer|pc|system|machine)?\b/i;

const CODE_RE =
  /\b(code|function|program|script|javascript|typescript|python|java\b|c\+\+|c#|css|html|sql|react|node\.?js|npm|bug|error|exception|stack ?trace|compile|refactor|debug|api|regex|algorithm|class|method|variable|database query)\b/i;
const CODE_ATTACHMENT_KINDS = ['code', 'text'];

const PROJECT_RE =
  /^\s*(?!how\s+(?:do|to|can|about|would))(?!what\s)(?!why\s)(?:please\s+)?\b(create|make|build|start|generate|scaffold|set ?up|setup)\b[^.?!]{0,50}\b(project|app|application|website|web ?site|server|folder|script|program|api|service|database|dashboard)\b/i;
const COMPLEX_AGENT_RE =
  /^\s*(?:please\s+)?\b(analy[sz]e|investigate|audit|review|research|refactor|migrate|optimi[sz]e|debug|plan)\b[^.?!]{0,50}\b(everything|entire|whole|all|across|multiple|several|the entire|the whole)\b/i;

const KNOWLEDGE_RE =
  /\b(my\s+(?:notes?|guides?|manuals?|files?|documents?|pdfs?|books?|papers?|knowledge\s+base)|i\s+taught\s+you|user-provided\s+knowledge|taught\s+you|from\s+(?:my|the)\s+(?:documents?|files?|notes?|pdfs?|knowledge)|in\s+my\s+knowledge|based\s+on\s+my|according\s+to\s+my|my\s+(?:uploaded|attached|shared)\s+\w+|what\s+does\s+my\s+\w+\s+say|what\s+(?:does|do)\s+the\s+(?:attached|uploaded)\s+\w+\s+say)\b/i;
const WEB_RE = /\b(search (?:the )?(?:web|internet|online)|google it|look (?:it )?up online|latest news|news (?:today|headlines|now)|current (?:news|weather|price|stock|exchange rate)|what'?s happening (?:today|now))\b/i;

const VOICE_RE = /^\s*(?:hey\s+)?by\s+ai\b[\s,.!?]*$/i;

const APP_COMMAND_RE =
  /^\s*(help|what can you do|commands|status|project list|projects|mobile status|pair status|security status|device list|devices|settings)\b[\s.?!]*$/i;

// -------------------------------------------------------------------- helpers

let requestCounter = 0;

/** Internal, monotonic, never shown in normal chat. */
export function nextRequestId(): string {
  requestCounter += 1;
  return `req_${Date.now().toString(36)}_${requestCounter.toString(36)}`;
}

const BASE_PRIORITY: Record<RequestCategory, Priority> = {
  FAST_LOCAL: 'P0',
  APP_COMMAND: 'P1',
  NORMAL_AI: 'P2',
  CODE: 'P2',
  KNOWLEDGE: 'P3',
  FILE_OPERATION: 'P3',
  DEVICE: 'P3',
  VOICE: 'P1',
  REMOTE_ACTION: 'P3',
  SECURITY: 'P4',
  WEB_RESEARCH: 'P3',
  PROJECT: 'P4',
  COMPLEX_AGENT: 'P5',
};

function decision(
  category: RequestCategory,
  reason: string,
  extra: Partial<RouteDecision> = {}
): RouteDecision {
  return {
    category,
    priority: extra.priority ?? BASE_PRIORITY[category],
    reason,
    requestId: nextRequestId(),
    skipPlanner: category !== 'PROJECT' && category !== 'COMPLEX_AGENT' && category !== 'SECURITY',
    ...extra,
  };
}

// ---------------------------------------------------------------- fast probes

/**
 * Attempts to classify AND solve a request entirely locally.
 * Returns null the moment anything is not confidently local.
 */
function tryFastLocal(text: string): { kind: FastKind; result: FastResult } | null {
  // 1. Conversions before time, so "how many seconds in 5 minutes" is not read
  //    as a time-of-day question.
  const conversion = tryHandleConversion(text);
  if (conversion) return { kind: 'CONVERSION', result: conversion };

  // 2. Percent-of before the generic calculator.
  const percent = tryHandlePercent(text);
  if (percent) return { kind: 'CALCULATOR', result: percent };

  // 3. Time in a named zone, before the generic "what time is it".
  const zoneMatch = text.match(TIME_IN_ZONE_RE);
  if (zoneMatch) {
    return { kind: 'TIME_IN_ZONE', result: handleTimeInZone(zoneMatch[1]) };
  }
  if (TIME_HERE_RE.test(text) && TIME_RE.test(text)) {
    return { kind: 'TIME', result: handleTime() };
  }

  // 4. Pure time-of-day questions.
  if (TIME_ONLY_RE.test(text)) return { kind: 'TIME', result: handleTime() };

  // 5. Relative dates (tomorrow / yesterday).
  const relative = text.match(RELATIVE_DATE_RE);
  if (relative) {
    const day = relative[1].toLowerCase() === 'tomorrow' ? 1 : relative[1].toLowerCase() === 'yesterday' ? -1 : 0;
    return { kind: 'RELATIVE_DATE', result: handleRelativeDate(day) };
  }

  // 6. Day of week, then full date, then year.
  if (DAY_RE.test(text)) return { kind: 'DAY', result: handleDay() };
  if (DATE_ONLY_RE.test(text)) return { kind: 'DATE', result: handleDate() };
  if (YEAR_RE.test(text)) {
    const r = handleDate();
    return { kind: 'DATE', result: { ...r, answer: `It is ${readClock().year}.` } };
  }

  // 7. Conversions stated as "how many X in Y".
  if (/\bhow many\b/i.test(text) && CONVERSION_RE.test(text)) {
    const c = tryHandleConversion(text.replace(/^.*?\bhow many\b/i, `convert ${text.match(/how many\s+([\d.]+\s*[a-z]+\s*(?:in|to)\s*[a-z]+)/i)?.[1] ?? ''}`));
    if (c) return { kind: 'CONVERSION', result: c };
  }

  // 8. Bare arithmetic. The pattern gate keeps prose out; the safe evaluator
  //    then decides whether it is genuinely computable.
  if (BARE_EXPRESSION_RE.test(text) && /[-+*/^%×÷]|\d/.test(text)) {
    const stripped = text
      .replace(/^\s*(?:what(?:'s| is)?\s*|calculate\s+|compute\s+|solve\s+|evaluate\s+)/i, '')
      .replace(/[?=]\s*$/, '')
      .trim();
    if (stripped && /\d/.test(stripped) && /[-+*/^%×÷]|\b(pi|e)\b|sqrt\s*\(/i.test(stripped)) {
      const evaluated = tryEvaluate(stripped);
      if (evaluated.ok) {
        const calc = tryHandleCalculation(stripped);
        if (calc) return { kind: 'CALCULATOR', result: calc };
      }
    }
  }

  // 9. Conversions, then definitions, then greetings/farewells.
  const directConversion = tryHandleConversion(text);
  if (directConversion) return { kind: 'CONVERSION', result: directConversion };

  const definition = tryHandleDefinition(text);
  if (definition) return { kind: 'DEFINITION', result: definition };

  const greeting = tryHandleGreeting(text);
  if (greeting) return { kind: 'GREETING', result: greeting };

  const farewell = tryHandleFarewell(text);
  if (farewell) return { kind: 'FAREWELL', result: farewell };

  return null;
}

// ------------------------------------------------------------------- the router

/**
 * Classifies one user message. Pure, synchronous, no I/O.
 *
 * Ordering matters and is deliberate:
 *  1. attachments (a file in hand changes what the request means)
 *  2. local fast path (cheapest possible answer)
 *  3. explicit app commands
 *  4. destructive / authenticated workflows
 *  5. security and project work
 *  6. knowledge and web
 *  7. general AI
 */
export function routeRequest(req: RouteRequest): RouteDecision {
  const text = (req.text ?? '').trim();
  const hasAttachment = Boolean(req.hasAttachment);
  const kinds = req.attachmentKinds ?? [];

  if (!text && !hasAttachment) {
    return decision('NORMAL_AI', 'empty message');
  }

  // A "by ai" voice wake alone is a no-op, not a question.
  if (VOICE_RE.test(text)) {
    return decision('VOICE', 'voice wake phrase', { fastKind: 'GREETING', skipPlanner: true, target: 'voice' });
  }

  // 1. Attachments: a file in hand means the user wants it read, not a plan.
  if (hasAttachment) {
    if (kinds.includes('image')) {
      return decision('FILE_OPERATION', 'image attachment', { target: 'vision' });
    }
    if (kinds.includes('pdf') || kinds.includes('document') || kinds.includes('spreadsheet') || kinds.includes('presentation')) {
      return decision('KNOWLEDGE', 'document attachment', { target: 'retrieval' });
    }
    if (kinds.some((k) => CODE_ATTACHMENT_KINDS.includes(k)) || CODE_RE.test(text)) {
      return decision('CODE', 'code attachment', { target: 'code-model' });
    }
    return decision('FILE_OPERATION', 'file attachment', { target: 'attachments' });
  }

  // 2. Fast local path. Anything confidently solvable here never touches a model.
  const fast = tryFastLocal(text);
  if (fast) {
    return decision('FAST_LOCAL', `local ${fast.kind}`, {
      fastKind: fast.kind,
      target: 'local',
      priority: 'P0',
    });
  }

  // 3. Known application commands, answered by the app itself.
  if (APP_COMMAND_RE.test(text)) {
    return decision('APP_COMMAND', 'known application command', { target: 'commands' });
  }

  // 4. Security work is explicit and goes to the security engine. A security
  //    QUESTION about this machine counts; the word "security" on its own does
  //    not, so ordinary conversation is never dragged into the security engine.
  if (SECURITY_SCAN_RE.test(text)) {
    return decision('SECURITY', 'explicit security scan request', { target: 'security' });
  }
  if (SECURITY_RE.test(text) && (SECURITY_QUESTION_RE.test(text) || /\b(this|my|it)\b/i.test(text))) {
    return decision('SECURITY', 'security keywords about this machine', { target: 'security' });
  }

  // 5. Device / pairing.
  if (PAIRING_RE.test(text) || DEVICE_RE.test(text)) {
    return decision('DEVICE', 'device or pairing request', { target: 'devices' });
  }

  // 6. Remote actions are authenticated and approval-gated.
  if (REMOTE_ACTION_RE.test(text)) {
    return decision('REMOTE_ACTION', 'remote device action', { target: 'remote' });
  }

  // 7. File operations.
  if (FILE_OP_RE.test(text)) {
    return decision('FILE_OPERATION', 'file operation request', { target: 'files' });
  }

  // 8. Project creation and genuinely complex multi-step work activate the planner.
  if (PROJECT_RE.test(text)) {
    return decision('PROJECT', 'project creation request', { target: 'planner' });
  }
  if (COMPLEX_AGENT_RE.test(text)) {
    return decision('COMPLEX_AGENT', 'complex multi-step request', { target: 'planner' });
  }

  // 9. Knowledge retrieval from the user's own stored material.
  if (KNOWLEDGE_RE.test(text)) {
    return decision('KNOWLEDGE', 'references user knowledge', { target: 'retrieval' });
  }

  // 10. Live web research.
  if (WEB_RE.test(text)) {
    return decision('WEB_RESEARCH', 'needs current web data', { target: 'web' });
  }

  // 11. Code work gets the code model.
  if (CODE_RE.test(text) && text.length > 25) {
    return decision('CODE', 'programming wording', { target: 'code-model' });
  }

  // 12. Voice input still needs the model, but never the planner.
  if (req.voice) {
    return decision('VOICE', 'voice input', { target: 'voice' });
  }

  // 13. Everything else is an ordinary conversation turn.
  return decision('NORMAL_AI', 'default — ordinary conversation', { target: 'model' });
}

/**
 * Does this category need a plan, a task record, or any of the heavy agent
 * machinery? Only PROJECT, COMPLEX_AGENT and SECURITY do.
 */
export function requiresPlanner(category: RequestCategory): boolean {
  return category === 'PROJECT' || category === 'COMPLEX_AGENT' || category === 'SECURITY';
}

/** Does this category need the AI model? FAST_LOCAL and APP_COMMAND do not. */
export function requiresModel(category: RequestCategory): boolean {
  return category !== 'FAST_LOCAL' && category !== 'APP_COMMAND';
}

export const REQUEST_CATEGORIES: readonly RequestCategory[] = [
  'FAST_LOCAL',
  'APP_COMMAND',
  'NORMAL_AI',
  'KNOWLEDGE',
  'WEB_RESEARCH',
  'SECURITY',
  'CODE',
  'PROJECT',
  'DEVICE',
  'VOICE',
  'REMOTE_ACTION',
  'FILE_OPERATION',
  'COMPLEX_AGENT',
] as const;

export { TIME_RE, DATE_RE };
