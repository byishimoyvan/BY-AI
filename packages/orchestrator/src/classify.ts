import type { AttachedFileInfo, TaskCategory, TaskComplexity, TaskProfile, TaskType } from './types';

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tiff']);
const CODE_EXT = new Set(['js', 'ts', 'tsx', 'jsx', 'py', 'java', 'c', 'cpp', 'h', 'hpp', 'cs', 'go', 'rs', 'rb', 'php', 'html', 'css', 'sql', 'ps1', 'sh', 'json', 'yaml', 'yml', 'xml', 'toml', 'ini']);

export interface ClassifyInput {
  text: string;
  category: TaskCategory;
  attachments?: AttachedFileInfo[];
  conversationContext?: string[];
}

export function classifyRequest(input: ClassifyInput): TaskProfile {
  const text = input.text.trim();
  const atts = input.attachments ?? [];
  const context = input.conversationContext ?? [];
  const kind = (name: string): string => (name.split('.').pop() ?? '').toLowerCase();

  const imageAttached = atts.length > 0 && atts.every((a) => IMAGE_EXT.has(kind(a.name)));
  const anyImage = atts.some((a) => IMAGE_EXT.has(kind(a.name)));
  const pdfAttached = atts.some((a) => kind(a.name) === 'pdf');
  const codeAttached = atts.some((a) => CODE_EXT.has(kind(a.name)));
  const low = text.toLowerCase();

  const localOnly = input.category === 'FAST_LOCAL';
  const wantsReasoning =
    /think|carefully|difficult|complex|reason|explain.*why|analyze|evaluate|prove|contradict/i.test(low) &&
    !/what time|what day|date/i.test(low);
  const wantsCoding =
    input.category === 'CODE' ||
    /code|script|function|bug|refactor|fix this|deploy|api\b|regex/i.test(low) ||
    codeAttached;
  const wantsKnowledge =
    input.category === 'KNOWLEDGE' || /search my|find .*in (my )?(documents?|pdfs?|files?|notes?|knowledge)|recall|remember/i.test(low);

  let taskType: TaskType;
  switch (input.category) {
    case 'FAST_LOCAL':
      taskType = 'LOCAL_COMMAND';
      break;
    case 'CODE':
      taskType = /bug|crash|why (does|is|are)|fail/.test(low)
        ? 'DEBUGGING'
        : /review/.test(low)
          ? 'CODE_REVIEW'
          : 'CODING';
      break;
    case 'KNOWLEDGE':
      taskType = 'KNOWLEDGE_SEARCH';
      break;
    case 'SECURITY':
      taskType = 'SECURITY_ANALYSIS';
      break;
    case 'FILE_OPERATION':
      taskType = pdfAttached ? 'PDF_ANALYSIS' : anyImage ? 'IMAGE_ANALYSIS' : 'DOCUMENT_ANALYSIS';
      break;
    case 'PROJECT':
      taskType = 'PROJECT_TASK';
      break;
    case 'DEVICE':
    case 'REMOTE_ACTION':
      taskType = 'DEVICE_TASK';
      break;
    case 'VOICE':
      taskType = 'VOICE';
      break;
    case 'WEB_RESEARCH':
      taskType = 'QUESTION_ANSWERING';
      break;
    case 'COMPLEX_AGENT':
      taskType = 'PLANNING';
      break;
    default:
      taskType = refineGeneral(low);
  }

  if (anyImage || pdfAttached || codeAttached) {
    if (anyImage && !pdfAttached) taskType = /what is in|see|look at|describe|ocr|read the text/.test(low) ? 'OCR' : 'IMAGE_ANALYSIS';
    else if (pdfAttached) taskType = 'PDF_ANALYSIS';
  }

  const complexity: TaskComplexity =
    localOnly
      ? 'LOW'
      : wantsReasoning ||
          input.category === 'COMPLEX_AGENT' ||
          taskType === 'PLANNING' ||
          taskType === 'CODE_REVIEW' ||
          taskType === 'SECURITY_ANALYSIS' ||
          low.length > 500
        ? 'HIGH'
        : low.length < 80
          ? 'LOW'
          : 'MEDIUM';

  const expectedOutputLength: 'short' | 'medium' | 'long' =
    taskType === 'WRITING' || taskType === 'SUMMARIZATION' || taskType === 'PLANNING' || taskType === 'CODING'
      ? 'medium'
      : (low.match(/(long|detailed|full|complete|thorough)/) ? 'long' : low.match(/(brief|short|quick)/) ? 'short' : 'short');

  return {
    taskType,
    category: input.category,
    complexity,
    requiresVision: imageAttached || anyImage,
    requiresCoding: wantsCoding,
    requiresReasoning: wantsReasoning || taskType === 'REASONING' || taskType === 'PLANNING',
    requiresEmbeddings: wantsKnowledge,
    requiresKnowledge: wantsKnowledge,
    requiresTools:
      input.category === 'DEVICE' ||
      input.category === 'REMOTE_ACTION' ||
      input.category === 'PROJECT' ||
      /list|show|run|stop|start|create|install|navigate/i.test(low),
    expectedOutputLength,
    urgency: false,
    userFiles: atts.map((a) => a.name),
    conversationContext: context,
    requestText: text,
    localOnly,
  };
}

function refineGeneral(low: string): TaskType {
  if (/translate|into (english|french|spanish|german|chinese|japanese)/.test(low)) return 'TRANSLATION';
  if (/summar|tl;dr|short version/.test(low)) return 'SUMMARIZATION';
  if (/write|draft|compose|poem|essay|letter|email/.test(low)) return 'WRITING';
  if (/classif|label|categoriz|which category/.test(low)) return 'CLASSIFICATION';
  if (/think|reason|explain why|difficult|prove/.test(low)) return 'REASONING';
  if (/hello|hi\b|hey|good (morning|afternoon|evening)/.test(low)) return 'GENERAL_CHAT';
  if (/\bwhat|who|when|where|how|why\b/.test(low)) return 'QUESTION_ANSWERING';
  return 'GENERAL_CHAT';
}

export function attachmentKinds(atts: AttachedFileInfo[]): string[] {
  return atts.map((a) => (a.name.split('.').pop() ?? '').toLowerCase());
}