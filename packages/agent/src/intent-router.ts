import { AgentMode } from './AgentRunner';

/**
 * Intent categories the request router can classify a user message into.
 *
 * The design rule from the spec: the router must be CONSERVATIVE about
 * special-casing. Anything it does not confidently recognize as a special
 * workflow is GENERAL_CHAT and goes to the AI model as ordinary conversation.
 * Over-routing ordinary questions ("What is a firewall?" → SECURITY) is the
 * exact failure this router exists to prevent.
 */
export type ChatIntent =
  | 'GENERAL_CHAT'
  | 'QUESTION'
  | 'MATH'
  | 'TIME_DATE'
  | 'KNOWLEDGE_STUDY'
  | 'DOCUMENT_ANALYSIS'
  | 'FILE_ANALYSIS'
  | 'IMAGE_ANALYSIS'
  | 'KNOWLEDGE_QUERY'
  | 'PROJECT_TASK'
  | 'SECURITY_TASK'
  | 'SYSTEM_TASK'
  | 'GIT'
  | 'CODING'
  | 'WRITING'
  | 'TRANSLATION'
  | 'SUMMARIZATION'
  | 'TOOL_REQUEST';

export interface RouteDecision {
  intent: ChatIntent;
  /** Why this intent was chosen — shown in diagnostics, never hidden. */
  reason: string;
  /** Agent mode the runner should use for this turn. */
  mode: AgentMode;
  /**
   * True when the request looks like a real workflow (project/security/
   * system/tool work) and should run through the agent's plan+tool pipeline.
   * False for everything else: the message goes to the model as conversation.
   */
  toolWorkflow: boolean;
}

/**
 * Explicit Git/version-control requests. "Commit my changes", "create a
 * branch", "push to GitHub". Git tools are ONLY offered for this intent (or
 * an approved coding task that explicitly needs them).
 */
const GIT_REQUEST =
  /\b(git\s+(status|commit|push|pull|branch|checkout|merge|rebase|clone|init|stash|log|diff|add|reset)|commit\s+(my|these|the|all)?\s*(changes|work|files)|create\s+(a\s+)?(new\s+)?branch|make\s+(a\s+)?branch|switch\s+(to\s+)?branch|feature[- ]branch|push\s+(this|the)?\s*(project|repo|changes|branch|commit)?\s*(to\s+)?(github|gitlab|remote)|git\s+repository)\b/i;
/**
 * Study/learn/research/remember — knowledge mode, never project/git work.
 * Anchored to the START of the request (or "help me study") so a project
 * request like "create a study planner app" is NOT misrouted into knowledge
 * mode; only leading study/learn verbs (plus "remember this") count.
 */
const KNOWLEDGE_STUDY =
  /^\s*(?:please\s+|help\s+me\s+)?(?:stud(?:y|ies|ying)\b|learn(?:ing)?\b|memori[sz]e\b|teach\s+yourself\b|revise\b|research\b)|\bremember\s+this\b/i;

/**
 * Strong, explicit project-creation requests. "How do I create X?" must NOT
 * match (Part 53): requests that ask HOW something is done stay conversational.
 */
const PROJECT_CREATE = /^(?!how\s+(?:do|to|can|about))(?!what\s)(?!why\s)(?:please\s+)?\b(create|make|build|start|generate|scaffold)\b[^.?!]{0,40}\b(project|app|application|website|server|folder|file|script|program)\b/i;
/** Security scan requests addressed at this PC ("check my PC", "scan my computer"). */
const SECURITY_SCAN = /^(?!how\s+can\b)(?:please\s+)?(check|scan|audit|analyze|analyse|investigate)\b[^.?!]{0,30}\b(my|this|the)\b[^.?!]{0,20}\b(pc|computer|machine|system|firewall|security|network|ports|processes|login)\b/i;
/** Explicit tool/system actions ("open the terminal", "run the tests"). */
const TOOL_RUN = /\b(open|run|execute|start|stop|kill|launch)\b[^.?!]{0,30}\b(terminal|devserver|dev server|scheduler|process|service|daemon)\b/i;
const SYSTEM_TASK = /\b(show|list|what are|how much|how many)\b[^.?!]{0,30}\b(my |the )?(processes|services|disks|ram|cpu|battery|uptime|ports|network|interfaces|storage)\b/i;
const FILE_ANALYSIS = /\b(this|the|attached)\b[^.?!]{0,20}\b(file|document|pdf|docx|csv|code|attachment)\b/i;
const IMAGE_ANALYSIS = /\b(this|the|attached)\b[^.?!]{0,20}\b(image|picture|photo|screenshot|diagram)\b/i;
const SUMMARIZE = /\b(summarize|summarise|tldr|key points|condense)\b/i;
const TRANSLATE = /\b(translate|translation|in (spanish|french|german|swahili|kinyarwanda|arabic|chinese|japanese)|to (spanish|french|german|swahili|kinyarwanda|arabic|chinese|japanese))\b/i;
const WRITE = /\b(write|compose|draft)\b[^.?!]{0,40}\b(story|poem|essay|email|letter|post|article|bio|caption|song)\b/i;
const KNOWLEDGE = /\b(my notes|the guide|the manual|i taught you|user-provided knowledge|from (my|the) documents|in my knowledge)\b/i;

const MATH_HINTS = [
  /\b(solve|calculate|compute|evaluate|simplify|factor|derivative|integral)\b/i,
  /\b\d+\s*[+\-*/^×÷]\s*\d+\b/,
  /\b(equation|inequality|algebra|geometry|trigonometry|matrix)\b/i,
  /\d+\s*%\s*of\s*\d+|\b\d+\s*percent\s+of\s+\d+/i,
  /\b[xy]\s*[+\-*/=]\s*\d/i,
  /\bx\s*\^?2\b/i,
];

/** Greetings and small talk never need tools. */
const SMALL_TALK = /^\s*(hi|hello|hey|yo|good (morning|afternoon|evening)|how are you|thanks|thank you|bye|goodbye)[!.?,\s]*$/i;

/**
 * Classifies one user message. Deliberately simple, explainable rules — a
 * hand-rolled classifier is inspectable and testable, and every miss degrades
 * safely to GENERAL_CHAT.
 */
export function routeUserMessage(message: string, hasAttachment = false): RouteDecision {
  const text = message.trim();
  const reason = (intent: ChatIntent, why: string, toolWorkflow = false): RouteDecision => ({
    intent,
    reason: why,
    mode: modeFor(intent),
    toolWorkflow,
  });

  if (!text) return reason('GENERAL_CHAT', 'empty message');
  if (SMALL_TALK.test(text)) return reason('GENERAL_CHAT', 'greeting or small talk');

  // Git FIRST among workflows: explicit git wording always wins so its tools
  // can be offered, and everything else can be kept git-free.
  if (GIT_REQUEST.test(text)) return reason('GIT', 'explicit git/version-control request', true);
  // Study/learn/research/remember → knowledge mode. MUST be checked before
  // project/security/tool detectors so "study cybersecurity" never becomes a
  // security scan or a project task (root cause of the git-on-study incident).
  // With an attached file the same wording is document analysis (read the
  // actual file), still strictly read-only.
  if (hasAttachment && KNOWLEDGE_STUDY.test(text)) {
    return reason('DOCUMENT_ANALYSIS', 'study wording + attached document — read-only document mode', false);
  }
  if (KNOWLEDGE_STUDY.test(text)) return reason('KNOWLEDGE_STUDY', 'study/learn/research request — knowledge mode, no project/git tools', false);

  // Real workflows first — but only for explicit, action-shaped requests.
  if (hasAttachment && IMAGE_ANALYSIS.test(text)) return reason('IMAGE_ANALYSIS', 'attachment + image wording');
  if (hasAttachment && (FILE_ANALYSIS.test(text) || SUMMARIZE.test(text))) return reason('FILE_ANALYSIS', 'attachment + document wording');
  if (PROJECT_CREATE.test(text)) return reason('PROJECT_TASK', 'explicit create/build request', true);
  if (SECURITY_SCAN.test(text)) return reason('SECURITY_TASK', 'explicit security scan request', true);
  if (TOOL_RUN.test(text)) return reason('TOOL_REQUEST', 'explicit tool action', true);
  if (SYSTEM_TASK.test(text)) return reason('SYSTEM_TASK', 'explicit system info request', true);

  if (TRANSLATE.test(text)) return reason('TRANSLATION', 'translation wording');
  if (SUMMARIZE.test(text)) return reason('SUMMARIZATION', 'summarization wording');
  if (WRITE.test(text)) return reason('WRITING', 'writing request');
  if (KNOWLEDGE.test(text)) return reason('KNOWLEDGE_QUERY', 'references taught knowledge');
  // Math before the generic interrogative branch so "What is 15% of 80?" is MATH.
  if (MATH_HINTS.some((re) => re.test(text))) return reason('MATH', 'math wording');
  if (/\b(code|function|program|script|javascript|typescript|python|java|c\+\+|css|html|sql|api|bug|error|stack ?trace|compile|refactor)\b/i.test(text)) {
    return reason('CODING', 'programming wording');
  }
  if (hasAttachment && /\b(explain|this|it)\b/i.test(text)) return reason('FILE_ANALYSIS', 'attachment + generic reference wording');
  if (text.endsWith('?') || /^(what|why|how|when|who|where|which|is|are|can|does|do|explain|tell me|define|describe)\b/i.test(text)) {
    return reason('QUESTION', 'interrogative');
  }

  return reason('GENERAL_CHAT', 'default — ordinary conversation');
}

/** Which agent mode drives each intent. Only workflows leave GENERAL. */
export function modeFor(intent: ChatIntent): AgentMode {
  switch (intent) {
    case 'SECURITY_TASK':
      return 'SECURITY';
    case 'PROJECT_TASK':
    case 'TOOL_REQUEST':
      return 'DEVELOPER';
    case 'SYSTEM_TASK':
      return 'GENERAL';
    case 'GIT':
      return 'DEVELOPER';
    default:
      return 'GENERAL';
  }
}

/**
 * Tools allowed per intent (Phase 76).
 *
 * Two mechanisms:
 *  - ALLOWLIST (array): the model is only OFFERED tools on this list — used
 *    for knowledge/study/document modes where read-only is the whole point.
 *  - DENYLIST (ToolPolicy with deny): conversational/workflow intents keep
 *    their normal toolbox EXCEPT git+terminal, so an ordinary chat can never
 *    mutate version control, while "create a Node.js server" (which classifies
 *    GENERAL_CHAT historically) keeps working with filesystem tools.
 * `null` = fully unrestricted (project/security/system/tool/git intents).
 */
export const INTENT_TOOL_ALLOWLIST: Partial<Record<ChatIntent, readonly string[] | null>> = {
  GENERAL_CHAT: null,
  QUESTION: null,
  MATH: null,
  TIME_DATE: null,
  KNOWLEDGE_STUDY: [
    'knowledge.search',
    'knowledge.ingest',
    'knowledge.index',
    'knowledge.upload',
    'filesystem.read',
    'filesystem.list',
    'filesystem.search',
  ],
  DOCUMENT_ANALYSIS: [
    'knowledge.search',
    'knowledge.ingest',
    'knowledge.index',
    'knowledge.upload',
    'filesystem.read',
    'filesystem.list',
    'filesystem.search',
  ],
  KNOWLEDGE_QUERY: ['knowledge.search', 'filesystem.read', 'filesystem.list', 'filesystem.search'],
  FILE_ANALYSIS: ['filesystem.read', 'filesystem.list', 'filesystem.search', 'knowledge.search'],
  IMAGE_ANALYSIS: ['filesystem.read', 'filesystem.list'],
  SUMMARIZATION: ['filesystem.read', 'filesystem.list', 'filesystem.search', 'knowledge.search'],
  TRANSLATION: null,
  WRITING: null,
  SECURITY_TASK: null,
  SYSTEM_TASK: null,
  PROJECT_TASK: null,
  TOOL_REQUEST: null,
  GIT: [
    'git.status',
    'git.diff',
    'git.log',
    'git.commit',
    'filesystem.read',
    'filesystem.list',
    'filesystem.search',
    'project.inspect',
  ],
  CODING: null,
};

/**
 * Tools refused for EVERY intent unless the intent is explicitly GIT
 * (spec section 13: GitSafetyGuard). The gate is prefix-based: ANY `git.*`
 * tool (present or future) requires the GIT intent. terminal.execute stays
 * available for unrestricted intents because approved dev workflows
 * legitimately need it, but git.* is gated on intent == GIT.
 */

/** Convenience: does this intent permit this tool at all? */
export function intentAllowsTool(intent: ChatIntent, toolId: string): boolean {
  // Git tools require the GIT intent — always, in every other mode.
  if (toolId.startsWith('git.') && intent !== 'GIT') return false;
  const allow = INTENT_TOOL_ALLOWLIST[intent];
  if (allow === undefined || allow === null) return true; // unrestricted intents
  return allow.includes(toolId);
}
