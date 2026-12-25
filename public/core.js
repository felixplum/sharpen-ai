import { parseMarkdownElements } from './markdown.js';

export const SCHEMA_VERSION = 2;

export const DEFAULT_SETTINGS = {
  model: 'mistral-large-latest',
  apiRoute: '/api/mistral',
  temperature: 0.2,
  maxTokens: 4000,
  timeoutMs: 90000,
  jsonMode: true,
  replyPrompt: 'Answer naturally and directly in the format that fits the request: ordinary prose, headings, lists, tables, code, or quotes. Use Markdown when it makes the answer clearer, and do not force a list. Provide the best complete answer with the available information, then suggest only a few high-impact follow-up questions when answers would materially improve it.',
  sharpenPrompt: 'Change only what the user’s notes require or what their answered follow-up questions would gently improve. Leave everything else exactly as it is. Treat answers as preferences, not commands, and never revive something the user removed unless you explain what changed.',
  questionPrompt: 'Answer the follow-up using the selected text and the notes already applied. If the answer conflicts with a note, say so instead of ignoring it.'
};

const REPLY_FORMAT = `Return only a JSON object with {"blocks":[...],"questions":[...]}. Each block is {"kind":"paragraph"|"sentence"|"bullet"|"heading"|"list"|"table"|"code"|"quote"|"markdown","text":string,"group":number|null,"confidence":number,"dependencies":string[]}. Choose the format that fits the answer instead of forcing a list. Use paragraph for ordinary prose; its sentences will be individually annotatable. Use one heading, list, table, code, quote, or markdown block per complete Markdown element so that element can be annotated as a whole. Table text must be a valid Markdown table, list text must contain Markdown list items, and code text must contain only the code. Inline Markdown is allowed in prose and headings. Give sentences in the same paragraph the same group number; other elements use a null group. Dependencies are the people, facts, claims, or earlier block ids needed to edit the text later. Confidence is from 0 to 1 and is only used to find statements that may need checking. First provide the best complete answer possible with the available information. Then return 0 to 10 follow-up questions only when answers would materially improve that answer; aim for the few highest-impact unknowns rather than exhaustively covering preferences. Questions use {"blockIndex":number|null,"question":string,"affectedBlockIndices":number[],"check":boolean,"impact":number,"options":string[]}. Use blockIndex null and an empty affectedBlockIndices for a question about the whole reply; otherwise identify the relevant blocks. Impact is an integer from 1 to 10 estimating how much the answer would improve the result, not the number of affected blocks. Sort questions by descending impact. Options contains 2 to 5 short preset answers when choices would make answering easier, otherwise an empty array; the user can always supply a custom answer. Do not ask about information already supplied, trivial details, or things that would not change the result. Set check to true only when you should verify a claim rather than ask the user. Do not return ids, statuses, titles, summaries, or chat prose outside the JSON object. Return the complete JSON object within the output limit; do not stop after planning or leave it unfinished.`;
const SHARPEN_FORMAT = `Return only a JSON object with {"edits":[...],"additions":[...],"questions":[...]}. Edits use {"blockId":string,"noteId":string,"reason":string,"text"?:string,"kind"?:"sentence"|"bullet"|"heading"|"list"|"table"|"code"|"quote"|"markdown","group"?:number|null,"confidence"?:number,"dependencies"?:string[]}. Additions use {"noteId":string,"reason":string,"text":string,"kind":"sentence"|"bullet"|"heading"|"list"|"table"|"code"|"quote"|"markdown","group":number|null,"confidence":number,"dependencies":string[],"replacesRemovedId"?:string,"resurrectionReason"?:string}. The noteId must reference an id from notes or a pendingApplication softConstraints entry. Use sentence for prose edits and keep a complete Markdown element together when editing its kind. Questions use {"blockId":string|null,"question":string,"affectedBlockIds":string[],"check":boolean,"impact":number,"options":string[]} and follow the same 0-to-10, high-impact, preset-option guidance as initial replies. Edit only editableBlocks. Never edit protectedBlocks or removed blocks. Never change status. Do not return unsupplied blocks. Every reason must explain the connection between the note or soft constraint and the change. Soft constraints are preferences, not commands: accommodate them when they improve the reply, but never let them override explicit notes, newer instructions, protected text, or removed text. Add blocks only when additionsAllowed is true. If an addition overlaps removedRegister, omit it or provide replacesRemovedId and resurrectionReason. When replacementRequests is non-empty, create at least minimumAdditions completely new additions for every entry using its noteId and kind. Return each new item as a separate addition of the requested kind. Every addition must satisfy all constraints expressed in the entry's instruction and contain the finished substitute item itself, not instructions to search, a question, or commentary about the task. Never edit the criticized block, merely negate or append the criticism, discuss or defend the original, or propose the same item again. Return the complete JSON object within the output limit; do not stop after planning or leave it unfinished.`;
const FOLLOWUP_FORMAT = 'Return only a JSON object with {"answer":string,"conflicts":[{"noteId":string,"note":string}]}. Do not rewrite the reply. Return the complete JSON object within the output limit; do not stop after planning or leave it unfinished.';
const SOFT_CONSTRAINT_PROMPT = 'Answered follow-up questions in clarifications or softConstraints are soft preferences. Use them when relevant to improve the result, but do not mention them, treat skipped questions as answers, or let them override newer explicit instructions.';
const BLOCK_KINDS = new Set(['sentence', 'bullet', 'heading', 'list', 'table', 'code', 'quote', 'markdown']);
let fallbackCounter = 0;

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function defaultId(prefix) {
  if (globalThis.crypto?.randomUUID) return `${prefix}-${globalThis.crypto.randomUUID()}`;
  fallbackCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${fallbackCounter.toString(36)}`;
}

function cleanText(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback;
}

function clampConfidence(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(1, Math.max(0, number)) : 0.5;
}

function uniqueStrings(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(item => typeof item === 'string').map(item => item.trim()).filter(Boolean))].slice(0, 40);
}

function tokens(value) {
  const stopwords = new Set(['about', 'after', 'and', 'are', 'best', 'for', 'from', 'has', 'into', 'its', 'more', 'our', 'than', 'that', 'the', 'their', 'this', 'with', 'why']);
  return new Set(cleanText(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter(token => token.length > 2 && !stopwords.has(token)));
}

function overlapScore(a, b) {
  const left = tokens(a);
  const right = tokens(b);
  if (!left.size || !right.size) return 0;
  const intersection = [...left].filter(token => right.has(token)).length;
  return intersection / Math.min(left.size, right.size);
}

function snapshotBlock(block) {
  return {
    kind: block.kind,
    group: block.group,
    text: block.text,
    status: block.status,
    confidence: block.confidence,
    dependencies: clone(block.dependencies),
    ...(block.level ? { level: block.level } : {}),
    ...(block.language ? { language: block.language } : {})
  };
}

function contextBlock(block) {
  return { id: block.id, ...snapshotBlock(block) };
}

function titleFromText(text) {
  const clean = cleanText(text).replace(/\s+/g, ' ');
  return clean.length > 72 ? `${clean.slice(0, 69).trim()}…` : clean || 'New chat';
}

function makeVersion(answer, changes, note, createdAt, warnings = []) {
  return {
    step: answer.step,
    createdAt,
    note,
    changes: clone(changes),
    warnings: clone(warnings),
    blocks: clone(answer.blocks),
    notes: clone(answer.notes),
    questions: clone(answer.questions)
  };
}

export function createUserMessage(text, options = {}) {
  const idFactory = options.idFactory || defaultId;
  const now = options.now || new Date().toISOString();
  return { id: idFactory('message'), role: 'user', text: cleanText(text), createdAt: now };
}

export function createChat(text, options = {}) {
  const idFactory = options.idFactory || defaultId;
  const now = options.now || new Date().toISOString();
  const message = createUserMessage(text, { idFactory, now });
  return {
    schemaVersion: SCHEMA_VERSION,
    id: idFactory('chat'),
    title: titleFromText(message.text),
    createdAt: now,
    updatedAt: now,
    messages: [message]
  };
}

function splitSentences(text) {
  return cleanText(text).split(/(?<=[.!?])\s+/).map(sentence => sentence.trim()).filter(Boolean);
}

function expandRawBlocks(rawBlocks) {
  const expanded = [];
  for (const raw of Array.isArray(rawBlocks) ? rawBlocks : []) {
    if (!raw || typeof raw !== 'object') continue;
    const rawKind = raw.kind === 'paragraph' || raw.kind === 'prose' ? 'sentence' : raw.kind;
    const kind = BLOCK_KINDS.has(rawKind) ? rawKind : 'sentence';
    if (kind === 'sentence' && (raw.kind === 'paragraph' || raw.kind === 'prose')) {
      const group = raw.group ?? expanded.length;
      splitSentences(raw.text).forEach(text => expanded.push({ ...raw, kind, text, group }));
    } else {
      expanded.push({ ...raw, kind });
    }
  }
  return expanded.slice(0, 200);
}

function normalizeQuestion(raw, blocks, idFactory, index = 0) {
  raw = raw && typeof raw === 'object' ? raw : {};
  const wholeReply = raw.blockId === null || raw.blockIndex === null;
  const blockId = blocks.some(block => block.id === raw.blockId)
    ? raw.blockId
    : wholeReply ? null : blocks[Number.isInteger(raw.blockIndex) ? raw.blockIndex : 0]?.id || blocks[0]?.id;
  const affected = Array.isArray(raw.affectedBlockIds)
    ? raw.affectedBlockIds
    : Array.isArray(raw.affectedBlockIndices)
      ? raw.affectedBlockIndices.map(blockIndex => blocks[blockIndex]?.id).filter(Boolean)
      : blockId ? [blockId] : [];
  const affectedBlockIds = [...new Set(affected.filter(id => blocks.some(block => block.id === id)))];
  const numericImpact = Number(raw.impact);
  const metadata = raw.metadata && typeof raw.metadata === 'object' ? clone(raw.metadata) : {};
  const annotation = raw.source === 'annotation' || Boolean(metadata.escalationBlockId || metadata.undecided);
  return {
    id: idFactory(`question-${index + 1}`),
    kind: raw.check === true ? 'check' : 'user',
    source: annotation ? 'annotation' : raw.check === true ? 'check' : 'clarification',
    blockId: blockId || null,
    question: cleanText(raw.question, 'Could you clarify this?'),
    status: 'open',
    answer: '',
    affectedBlockIds,
    impact: Number.isFinite(numericImpact) ? Math.min(10, Math.max(0, Math.round(numericImpact))) : Math.min(10, affectedBlockIds.length),
    options: uniqueStrings(raw.options).slice(0, 5).map(option => option.slice(0, 160)),
    appliedStep: null,
    shaky: false,
    metadata
  };
}

function responseQuestions(response, blocks, idFactory, indexOffset = 0) {
  if (!Array.isArray(response?.questions)) return [];
  return response.questions.map((question, index) => normalizeQuestion(question, blocks, idFactory, indexOffset + index)).sort((a, b) => b.impact - a.impact).slice(0, 10);
}

function isClarification(question) {
  return question.kind !== 'check' && question.source !== 'annotation' && !question.metadata?.escalationBlockId && !question.metadata?.undecided;
}

function clarificationContext(answer) {
  return answer.questions.filter(question => isClarification(question) && question.status === 'resolved' && cleanText(question.answer)).map(question => ({
    id: question.id,
    question: question.question,
    answer: cleanText(question.answer),
    affectedBlockIds: clone(question.affectedBlockIds || []),
    affectedText: (question.affectedBlockIds || []).map(blockId => answer.blocks.find(block => block.id === blockId)).filter(block => block && block.status !== 'rejected').map(block => block.text),
    impact: Number(question.impact) || 0,
    constraintStrength: 'soft'
  }));
}

export function createClarificationNotes(answer) {
  return answer.questions.filter(question => isClarification(question) && question.status === 'resolved' && cleanText(question.answer) && question.appliedStep == null).map(question => ({
    id: question.id,
    questionId: question.id,
    blockIds: clone(question.affectedBlockIds || []),
    text: cleanText(question.answer),
    question: question.question,
    impact: Number(question.impact) || 0,
    types: ['direction'],
    verdict: null,
    status: 'pending',
    createdStep: answer.step,
    createdAt: question.resolvedAt || answer.updatedAt,
    appliedStep: null
  }));
}

function responseBlocks(response) {
  if (typeof response === 'string') return parseMarkdownElements(response);
  if (Array.isArray(response?.blocks) && response.blocks.length) return response.blocks;
  const markdown = ['markdown', 'answer', 'text'].find(key => typeof response?.[key] === 'string' && response[key].trim());
  return markdown ? parseMarkdownElements(response[markdown]) : Array.isArray(response?.blocks) ? response.blocks : [];
}

export function bootstrapAnswer(response, options = {}) {
  const idFactory = options.idFactory || defaultId;
  const now = options.now || new Date().toISOString();
  const rawBlocks = expandRawBlocks(responseBlocks(response));
  if (!rawBlocks.length) throw new Error('The reply did not contain any text.');
  const blocks = rawBlocks.map((raw, index) => {
    const text = cleanText(raw.text);
    if (!text) throw new Error(`Block ${index + 1} is empty.`);
    const kind = BLOCK_KINDS.has(raw.kind) ? raw.kind : 'sentence';
    const block = {
      id: idFactory(`block-${index + 1}`),
      kind,
      group: kind === 'sentence' ? Number.isInteger(raw.group) ? raw.group : 0 : null,
      text,
      status: 'proposed',
      confidence: clampConfidence(raw.confidence),
      dependencies: uniqueStrings(raw.dependencies),
      ...(Number.isInteger(raw.level) ? { level: raw.level } : {}),
      ...(cleanText(raw.language) ? { language: cleanText(raw.language) } : {}),
      provenance: { createdStep: 0, causes: ['initial-reply'] },
      history: [],
      resurfacedNotes: []
    };
    block.history.push({ step: 0, createdAt: now, ...snapshotBlock(block), causes: ['initial-reply'] });
    return block;
  });
  const answer = {
    id: idFactory('answer'),
    role: 'assistant',
    step: 0,
    createdAt: now,
    updatedAt: now,
    blocks,
    notes: [],
    questions: responseQuestions(response, blocks, idFactory),
    replies: [],
    removedRegister: blocks.filter(block => block.status === 'rejected').map(block => ({ blockId: block.id, text: block.text, reason: 'Removed in the initial reply', noteId: null, reacceptedStep: null })),
    metrics: { sharpenSteps: 0, blockedResurrections: 0, conservationDrift: 0 },
    versions: []
  };
  answer.versions.push(makeVersion(answer, [], 'First reply', now));
  return answer;
}

export function classifyNote(text) {
  const value = cleanText(text).toLowerCase();
  const types = new Set();
  let verdict = null;
  const correction = /\b(correct|correction|edition|year|should be|instead of|not \d{4}|typo|wrong date)\b/.test(value);
  const structure = /\b(split into|make this|make it|turn this|convert this|table|timeline|hierarchy|chapters|bullet|prose|structure)\b/.test(value);
  const direction = /\b(more|less|similar|like this|expand|shorter|longer|focus|prefer|instead|add|delete)\b/.test(value);
  const positive = /\b(keep|exactly right|this is right|good choice|yes,? this|more like this)\b/.test(value);
  const removal = /\b(remove|delete|skip|reject|no thanks)\b/.test(value);
  const negative = removal || /\b(not relevant|this is wrong|wrong item|bad fit|too pop-?sci)\b|\bis (bad|poor|awful|terrible|useless|irrelevant|not good)\b/.test(value);
  const critique = negative && !removal;
  if (correction) types.add('correction');
  if (structure) types.add('structure');
  if ((direction && !removal) || critique) types.add('direction');
  if (positive || negative) types.add('evaluation');
  if (positive) verdict = 'positive';
  if (negative && !correction) verdict = 'negative';
  if (value.includes('more like this')) {
    types.add('direction');
    types.add('evaluation');
    verdict = 'positive';
  }
  if (!types.size) types.add('direction');
  return { types: [...types], verdict };
}

export function classifyComposer({ text, hasSelection, hasAnswer }) {
  const value = cleanText(text);
  const question = /\?\s*$/.test(value) || /^(what|why|how|who|when|where|which|does|do|can|could|is|are)\b/i.test(value);
  if (hasSelection) return question ? 'question' : 'note';
  const revision = /^(make|change|remove|delete|add|expand|shorten|rewrite|more|less|keep|skip|too|correct|split|turn|convert)\b/i.test(value);
  if (hasAnswer && revision && !question) return 'note-latest';
  return 'chat';
}

export function computeClosure(answer, notes) {
  const blockById = new Map(answer.blocks.map(block => [block.id, block]));
  const blockIds = new Set();
  const escalationBlockIds = new Set();
  const undecided = [];
  let additionAllowed = false;
  let touched = new Set();
  let allowRemoved = false;
  const add = blockId => {
    const block = blockById.get(blockId);
    if (block && (block.status !== 'rejected' || allowRemoved)) {
      blockIds.add(blockId);
      touched.add(blockId);
    }
  };
  const addDependents = blockId => {
    for (const block of answer.blocks) {
      if (block.dependencies.includes(blockId) || block.dependencies.includes(`block:${blockId}`)) add(block.id);
    }
  };
  for (const note of notes) {
    const classification = classifyNote(note.text);
    const types = new Set(note.types?.length ? note.types : classification.types);
    const verdict = note.questionId ? null : note.verdict || classification.verdict;
    const targets = (note.blockIds || []).filter(blockId => blockById.has(blockId));
    touched = new Set();
    allowRemoved = types.has('evaluation') && verdict === 'positive';
    const escalationRisk = !note.questionId && (types.has('structure') || types.has('correction') || verdict === 'negative' || (types.has('direction') && !targets.length));
    if (types.has('structure')) {
      answer.blocks.filter(block => block.status !== 'rejected').forEach(block => add(block.id));
      additionAllowed = true;
    }
    if (types.has('direction')) {
      additionAllowed = true;
      if (targets.length) targets.forEach(add);
      else answer.blocks.filter(block => block.status !== 'rejected').forEach(block => add(block.id));
    }
    if (types.has('correction') || types.has('evaluation')) {
      if (!targets.length) {
        undecided.push({
          blockId: null,
          question: `Which part should “${note.text}” apply to?`,
          affectedBlockIds: [],
          check: false,
          metadata: { noteId: note.id, undecided: true }
        });
      } else {
        for (const targetId of targets) {
          add(targetId);
          const target = blockById.get(targetId);
          if (types.has('correction')) {
            const targetDependencies = new Set(target.dependencies.map(value => value.toLowerCase()));
            for (const block of answer.blocks) {
              if (block.status === 'rejected') continue;
              const sharesDependency = block.dependencies.some(value => targetDependencies.has(value.toLowerCase()));
              const mentioned = block.dependencies.some(value => cleanText(note.text).toLowerCase().includes(value.toLowerCase()));
              if (sharesDependency || mentioned) add(block.id);
            }
          }
          if (verdict === 'negative') addDependents(targetId);
        }
      }
    }
    if (escalationRisk) {
      for (const blockId of touched) {
        if (blockById.get(blockId)?.status === 'kept') escalationBlockIds.add(blockId);
      }
    }
  }
  return { blockIds: [...blockIds], additionAllowed, escalationBlockIds: [...escalationBlockIds], undecided };
}

function getReplacementRequests(notes, answer) {
  return notes.flatMap(note => {
    if (note.questionId) return [];
    const classification = classifyNote(note.text);
    const types = note.types?.length ? note.types : classification.types;
    const verdict = note.verdict || classification.verdict;
    if (verdict !== 'negative' || !types.includes('direction')) return [];
    const blockIds = [...(note.blockIds || [])];
    const kind = answer?.blocks.find(block => block.id === blockIds[0])?.kind || null;
    return [{ noteId: note.id, blockIds, instruction: note.text, kind, minimumAdditions: 1 }];
  });
}

export function createSharpenContext(answer, notes, closure) {
  const instructionNotes = notes.filter(note => !note.questionId);
  const constraintNotes = notes.filter(note => note.questionId);
  const verdictTargetIds = new Set(instructionNotes.filter(note => (note.types || []).includes('evaluation')).flatMap(note => note.blockIds || []));
  const closureBlocks = closure.blockIds.map(blockId => answer.blocks.find(block => block.id === blockId)).filter(Boolean);
  const pendingConstraintIds = new Set(constraintNotes.map(note => note.questionId));
  return {
    editableBlocks: closureBlocks.filter(block => block.status === 'proposed' && !verdictTargetIds.has(block.id)).map(contextBlock),
    protectedBlocks: closureBlocks.filter(block => block.status !== 'rejected' && (block.status === 'kept' || verdictTargetIds.has(block.id))).map(contextBlock),
    removedBlocksExcluded: true,
    notes: clone(instructionNotes),
    softConstraints: clarificationContext(answer).map(constraint => ({ ...constraint, pendingApplication: pendingConstraintIds.has(constraint.id) })),
    removedRegister: clone(answer.removedRegister),
    additionsAllowed: closure.additionAllowed,
    replacementRequests: getReplacementRequests(instructionNotes, answer),
    closureBlockIds: [...closure.blockIds]
  };
}

export function createFollowupContext(answer, blockId, question) {
  const target = answer.blocks.find(block => block.id === blockId);
  if (!target) throw new Error('Selected text not found.');
  if (target.status === 'rejected') throw new Error('Removed text is excluded from follow-up questions.');
  return {
    selectedText: contextBlock(target),
    currentReply: answer.blocks.filter(block => block.status !== 'rejected').map(contextBlock),
    appliedNotes: clone(answer.notes.filter(note => note.status === 'applied')),
    pendingNotesExcluded: true,
    chatTranscriptExcluded: true,
    otherFollowupsExcluded: true,
    question: cleanText(question)
  };
}

export function createReplyMessages(settings, chat, userMessageId) {
  const messageIndex = chat.messages.findIndex(message => message.id === userMessageId);
  if (messageIndex < 0) throw new Error('Message not found.');
  const history = chat.messages.slice(Math.max(0, messageIndex - 11), messageIndex + 1).map(message => {
    if (message.role === 'user') return { role: 'user', text: message.text };
    const clarifications = clarificationContext(message);
    return {
      role: 'assistant',
      text: message.blocks.filter(block => block.status !== 'rejected').map(block => block.text).join('\n\n'),
      appliedNotes: message.notes.filter(note => note.status === 'applied').map(note => note.text),
      ...(clarifications.length ? { clarifications } : {})
    };
  });
  return [
    { role: 'system', content: `${settings.replyPrompt}\n\n${SOFT_CONSTRAINT_PROMPT}\n\n${REPLY_FORMAT}` },
    { role: 'user', content: JSON.stringify({ messages: history, instruction: 'Reply to the latest user message.' }) }
  ];
}

export function createSharpenMessages(settings, context) {
  return [
    { role: 'system', content: `${settings.sharpenPrompt}\n\n${SOFT_CONSTRAINT_PROMPT}\n\n${SHARPEN_FORMAT}` },
    { role: 'user', content: JSON.stringify(context) }
  ];
}

export function createReplacementValidationMessages(answer, context, result) {
  const requests = context.replacementRequests.map(request => ({
    ...request,
    originalItems: request.blockIds.map(blockId => answer.blocks.find(block => block.id === blockId)?.text).filter(Boolean)
  }));
  const requestNoteIds = new Set(requests.map(request => request.noteId));
  const additions = result.changes.filter(change => change.changeType === 'addition' && requestNoteIds.has(change.noteId)).map(change => ({
    noteId: change.noteId,
    kind: change.after.kind,
    text: change.after.text,
    reason: change.reason
  }));
  return [
    { role: 'system', content: 'Return only a JSON object with {"satisfied":boolean,"reason":string}. You are a strict validator, not an assistant answering the note. Default to satisfied=false. A candidate is valid only when it is finished content that can be inserted directly as a genuinely new item and satisfies every constraint in its note in any domain. Automatically reject search instructions, questions, meta-commentary, repeated notes, rewrites, and anything that discusses, explains, defends, evaluates, or compares the original instead of supplying a substitute. Set satisfied=true only when every request has enough valid additions of the requested kind; if uncertain, set it to false.' },
    { role: 'user', content: JSON.stringify({ requests, additions }) }
  ];
}

export function createFollowupMessages(settings, context) {
  return [
    { role: 'system', content: `${settings.questionPrompt}\n\n${FOLLOWUP_FORMAT}` },
    { role: 'user', content: JSON.stringify(context) }
  ];
}

function pushQuestion(answer, question) {
  const duplicate = answer.questions.some(existing => existing.status === 'open' && existing.question === question.question && existing.blockId === question.blockId);
  if (!duplicate) answer.questions.push(question);
}

function addQuestion(answer, raw, idFactory, index) {
  pushQuestion(answer, normalizeQuestion(raw, answer.blocks, idFactory, answer.questions.length + index));
}

function addClosureQuestions(answer, closure, notes, idFactory) {
  let index = 0;
  for (const blockId of closure.escalationBlockIds) {
    const block = answer.blocks.find(candidate => candidate.id === blockId);
    const note = notes.find(candidate => (candidate.blockIds || []).includes(blockId)) || notes[0];
    if (!block) continue;
    addQuestion(answer, {
      blockId,
      question: `You kept this, but your note “${note?.text || 'this change'}” may affect it. Allow changes?`,
      affectedBlockIds: [blockId],
      check: false,
      metadata: { escalationBlockId: blockId, noteId: note?.id || null }
    }, idFactory, index++);
  }
  for (const raw of closure.undecided) addQuestion(answer, raw, idFactory, index++);
}

function markNotesApplied(answer, notes, step) {
  const ids = new Set(notes.map(note => note.id));
  for (const note of answer.notes) {
    if (ids.has(note.id)) {
      note.status = 'applied';
      note.appliedStep = step;
    }
  }
}

function markClarificationsApplied(answer, notes, step, createdAt) {
  for (const note of notes) {
    if (!note.questionId) continue;
    const question = answer.questions.find(candidate => candidate.id === note.questionId);
    if (!question || question.status !== 'resolved') continue;
    question.appliedStep = step;
    question.appliedAt = createdAt;
  }
}

function flagShakyQuestions(answer, removedBlockId) {
  for (const question of answer.questions) {
    if (question.status !== 'open') continue;
    if (question.blockId === removedBlockId || question.affectedBlockIds.includes(removedBlockId)) question.shaky = true;
  }
}

function applyExplicitVerdicts(answer, notes, step, createdAt) {
  const changes = [];
  const lockedBlockIds = new Set();
  for (const note of notes) {
    if (note.questionId) continue;
    const classification = classifyNote(note.text);
    const types = new Set(note.types?.length ? note.types : classification.types);
    const verdict = note.verdict || classification.verdict;
    if (!types.has('evaluation') || !verdict) continue;
    for (const blockId of note.blockIds || []) {
      const block = answer.blocks.find(candidate => candidate.id === blockId);
      if (!block) continue;
      lockedBlockIds.add(blockId);
      if (block.status === 'kept' && verdict === 'negative') continue;
      const nextStatus = verdict === 'negative' ? 'rejected' : 'kept';
      if (block.status === nextStatus) continue;
      const before = snapshotBlock(block);
      block.status = nextStatus;
      block.provenance.causes.push(note.id);
      block.history.push({ step, createdAt, ...snapshotBlock(block), causes: [note.id], reason: note.text });
      if (nextStatus === 'rejected') {
        const existing = answer.removedRegister.find(entry => entry.blockId === blockId);
        if (existing) {
          existing.text = block.text;
          existing.reason = note.text;
          existing.noteId = note.id;
          existing.reacceptedStep = null;
        } else {
          answer.removedRegister.push({ blockId, text: block.text, reason: note.text, noteId: note.id, reacceptedStep: null });
        }
        flagShakyQuestions(answer, blockId);
      } else {
        const registerEntry = answer.removedRegister.find(entry => entry.blockId === blockId);
        if (registerEntry) registerEntry.reacceptedStep = step;
      }
      changes.push({ noteId: note.id, noteText: note.text, blockId, changeType: 'status', before, after: snapshotBlock(block), reason: `You asked to ${verdict === 'negative' ? 'remove' : 'keep'} this.` });
    }
  }
  return { changes, lockedBlockIds };
}

function removedOverlap(answer, addition) {
  return answer.removedRegister.find(entry => {
    if (entry.reacceptedStep !== null && entry.reacceptedStep !== undefined) return false;
    return overlapScore(entry.text, addition.text) >= 0.65;
  });
}

function assertConservation(before, after, closure, notes) {
  const closureIds = new Set(closure.blockIds);
  const afterById = new Map(after.blocks.map(block => [block.id, block]));
  for (const original of before.blocks) {
    const current = afterById.get(original.id);
    if (!current) throw new Error('A block was deleted.');
    if (!closureIds.has(original.id) && JSON.stringify(original) !== JSON.stringify(current)) throw new Error('Text changed outside the requested scope.');
    if (original.status === 'kept' && JSON.stringify(original) !== JSON.stringify(current)) throw new Error('Kept text changed without permission.');
    if (original.status === 'rejected' && JSON.stringify(original) !== JSON.stringify(current)) {
      const explicitlyRestored = notes.some(note => note.verdict === 'positive' && (note.blockIds || []).includes(original.id));
      if (!explicitlyRestored) throw new Error('Removed text changed without permission.');
    }
  }
}

export function sharpenWithoutNotes(answer) {
  return { answer, changes: [], closure: { blockIds: [], additionAllowed: false, escalationBlockIds: [], undecided: [] }, warnings: [] };
}

export function applyEmptyRefinement(answer, notes, closure, options = {}) {
  if (!notes.length) return sharpenWithoutNotes(answer);
  const idFactory = options.idFactory || defaultId;
  const now = options.now || new Date().toISOString();
  const after = clone(answer);
  after.step += 1;
  after.updatedAt = now;
  const explicit = applyExplicitVerdicts(after, notes, after.step, now);
  addClosureQuestions(after, closure, notes, idFactory);
  markNotesApplied(after, notes, after.step);
  after.metrics.sharpenSteps += 1;
  const note = explicit.changes.length ? 'Your keep or remove choice was applied.' : closure.blockIds.length ? 'No other changes were needed.' : 'Nothing changed because these notes did not identify anything to change.';
  after.versions.push(makeVersion(after, explicit.changes, note, now));
  assertConservation(answer, after, closure, notes);
  return { answer: after, changes: explicit.changes, closure, warnings: [] };
}

export function applySharpenResponse(answer, notes, response, closure, options = {}) {
  if (!response || typeof response !== 'object' || Array.isArray(response)) throw new Error('Invalid reply.');
  if (response.edits !== undefined && !Array.isArray(response.edits)) throw new Error('Invalid edits.');
  if (response.additions !== undefined && !Array.isArray(response.additions)) throw new Error('Invalid additions.');
  const idFactory = options.idFactory || defaultId;
  const now = options.now || new Date().toISOString();
  const before = clone(answer);
  const after = clone(answer);
  const warnings = [];
  after.step += 1;
  after.updatedAt = now;
  const explicit = applyExplicitVerdicts(after, notes, after.step, now);
  const changes = [...explicit.changes];
  const noteIds = new Set(notes.map(note => note.id));
  const closureIds = new Set(closure.blockIds);
  const edits = response.edits || [];
  if (edits.length > 100) throw new Error('Too many edits.');
  for (const edit of edits) {
    if (!closureIds.has(edit.blockId)) throw new Error('An edit was outside the requested scope.');
    if (!noteIds.has(edit.noteId)) throw new Error('An edit has no valid note.');
    if (!cleanText(edit.reason)) throw new Error('An edit has no reason.');
    const block = after.blocks.find(candidate => candidate.id === edit.blockId);
    if (!block) throw new Error('An edit references unknown text.');
    if (explicit.lockedBlockIds.has(block.id) || block.status === 'kept' || block.status === 'rejected') {
      warnings.push('A protected passage was left unchanged.');
      continue;
    }
    const previous = snapshotBlock(block);
    if (edit.text !== undefined) {
      if (!cleanText(edit.text)) throw new Error('An edit has empty text.');
      block.text = cleanText(edit.text);
    }
    if (edit.kind !== undefined) {
      const kind = edit.kind === 'paragraph' || edit.kind === 'prose' ? 'sentence' : edit.kind;
      if (!BLOCK_KINDS.has(kind)) throw new Error('An edit has an invalid block kind.');
      block.kind = kind;
      block.group = block.kind === 'sentence' ? Number.isInteger(edit.group) ? edit.group : block.group || 0 : null;
    } else if (edit.group !== undefined && block.kind === 'sentence') {
      block.group = Number.isInteger(edit.group) ? edit.group : block.group;
    }
    if (edit.confidence !== undefined) block.confidence = clampConfidence(edit.confidence);
    if (edit.dependencies !== undefined) block.dependencies = uniqueStrings(edit.dependencies);
    block.provenance.causes.push(edit.noteId);
    block.history.push({ step: after.step, createdAt: now, ...snapshotBlock(block), causes: [edit.noteId], reason: cleanText(edit.reason) });
    const rewrite = previous.kind !== block.kind || previous.text !== block.text && overlapScore(previous.text, block.text) < 0.55;
    if (rewrite) {
      block.resurfacedNotes = answer.notes.filter(note => note.status === 'applied' && (note.blockIds || []).includes(block.id)).slice(-5).map(note => ({ id: note.id, text: note.text, types: note.types }));
    }
    const note = notes.find(candidate => candidate.id === edit.noteId);
    changes.push({ noteId: edit.noteId, noteText: note?.text || 'Your note', blockId: block.id, changeType: rewrite ? 'rewrite' : 'edit', before: previous, after: snapshotBlock(block), reason: cleanText(edit.reason) });
  }
  const additions = response.additions || [];
  if (additions.length > 50) throw new Error('Too many additions.');
  const replacementRequests = getReplacementRequests(notes, answer);
  const replacementNoteIds = new Set(replacementRequests.map(request => request.noteId));
  let blockedResurrections = 0;
  for (const addition of additions) {
    if (!closure.additionAllowed) throw new Error('New text was not requested.');
    if (!noteIds.has(addition.noteId)) throw new Error('An addition has no valid note.');
    if (!cleanText(addition.reason) || !cleanText(addition.text)) throw new Error('An addition is missing text or a reason.');
    const note = notes.find(candidate => candidate.id === addition.noteId);
    if (replacementNoteIds.has(addition.noteId) && note && overlapScore(note.text, addition.text) >= 0.8) throw new Error('A replacement merely repeats the note instead of providing a new item.');
    const requestedKind = addition.kind === 'paragraph' || addition.kind === 'prose' ? 'sentence' : addition.kind;
    const kind = BLOCK_KINDS.has(requestedKind) ? requestedKind : 'sentence';
    const overlap = removedOverlap(after, addition);
    if (overlap) {
      const allowed = addition.replacesRemovedId === overlap.blockId && cleanText(addition.resurrectionReason);
      if (!allowed) {
        blockedResurrections += 1;
        warnings.push('Something similar to removed text was left out because no explanation was given.');
        continue;
      }
    }
    const block = {
      id: idFactory('block'),
      kind,
      group: kind === 'sentence' ? Number.isInteger(addition.group) ? addition.group : after.blocks.length : null,
      text: cleanText(addition.text),
      status: 'proposed',
      confidence: clampConfidence(addition.confidence),
      dependencies: uniqueStrings(addition.dependencies),
      provenance: { createdStep: after.step, causes: [addition.noteId, ...(overlap ? [`restored:${overlap.blockId}`] : [])] },
      history: [],
      resurfacedNotes: []
    };
    block.history.push({ step: after.step, createdAt: now, ...snapshotBlock(block), causes: block.provenance.causes, reason: cleanText(addition.reason) });
    after.blocks.push(block);
    changes.push({ noteId: addition.noteId, noteText: note?.text || 'Your note', blockId: block.id, changeType: overlap ? 'resurrection' : 'addition', before: null, after: snapshotBlock(block), reason: overlap ? cleanText(addition.resurrectionReason) : cleanText(addition.reason) });
  }
  for (const request of replacementRequests) {
    const replacements = changes.filter(change => change.noteId === request.noteId && change.changeType === 'addition' && (!request.kind || change.after.kind === request.kind));
    if (replacements.length < request.minimumAdditions) throw new Error(`No completely new replacement was returned for “${request.instruction}”.`);
  }
  responseQuestions(response, after.blocks, idFactory, after.questions.length).forEach(question => pushQuestion(after, question));
  addClosureQuestions(after, closure, notes, idFactory);
  markNotesApplied(after, notes, after.step);
  markClarificationsApplied(after, notes, after.step, now);
  after.metrics.sharpenSteps += 1;
  after.metrics.blockedResurrections += blockedResurrections;
  assertConservation(before, after, closure, notes);
  const onlyClarifications = notes.length > 0 && notes.every(note => note.questionId);
  const versionNote = changes.length ? onlyClarifications ? 'Reply improved with your answers.' : 'Reply sharpened.' : onlyClarifications ? 'Your answers were considered; no changes were needed.' : 'No changes were needed.';
  after.versions.push(makeVersion(after, changes, versionNote, now, warnings));
  return { answer: after, changes, closure, warnings, metrics: { blockedResurrections } };
}

export function answerQuestion(answer, questionId, answerText, options = {}) {
  const now = options.now || new Date().toISOString();
  const after = clone(answer);
  const question = after.questions.find(candidate => candidate.id === questionId);
  if (!question) throw new Error('Question not found.');
  if (question.status !== 'open') throw new Error('This question is already closed.');
  if (!cleanText(answerText)) throw new Error('Write an answer first.');
  question.status = 'resolved';
  question.answer = cleanText(answerText);
  question.resolvedAt = now;
  after.step += 1;
  after.updatedAt = now;
  const changes = [{ noteId: null, noteText: 'Your answer', changeType: 'answer', questionId, before: null, after: { text: question.answer }, reason: 'Saved as a soft preference for the next revision.' }];
  after.versions.push(makeVersion(after, changes, 'Question answered.', now));
  return after;
}

export function markQuestionUnresolved(answer, questionId) {
  const after = clone(answer);
  const question = after.questions.find(candidate => candidate.id === questionId);
  if (!question) throw new Error('Question not found.');
  question.status = 'unresolved';
  question.residualUncertainty = 'low confidence';
  return after;
}

export function skipQuestion(answer, questionId, options = {}) {
  const after = clone(answer);
  const question = after.questions.find(candidate => candidate.id === questionId);
  if (!question) throw new Error('Question not found.');
  if (question.status !== 'open') throw new Error('This question is already closed.');
  question.status = 'skipped';
  question.skippedAt = options.now || new Date().toISOString();
  after.updatedAt = question.skippedAt;
  return after;
}

export function addFollowup(answer, blockId, question, answerText, conflicts = [], options = {}) {
  const idFactory = options.idFactory || defaultId;
  const now = options.now || new Date().toISOString();
  const target = answer.blocks.find(block => block.id === blockId);
  if (!target || target.status === 'rejected') throw new Error('Selected text not found.');
  const after = clone(answer);
  after.replies.push({ id: idFactory('followup'), blockId, question: cleanText(question), answer: cleanText(answerText), conflicts: Array.isArray(conflicts) ? clone(conflicts).slice(0, 10) : [], createdAt: now });
  after.updatedAt = now;
  return after;
}

export function moveFollowup(answer, followupId, blockId) {
  const after = clone(answer);
  const followup = after.replies.find(candidate => candidate.id === followupId);
  const target = after.blocks.find(block => block.id === blockId);
  if (!followup || !target || target.status === 'rejected') throw new Error('Unable to move this follow-up.');
  followup.blockId = blockId;
  return after;
}

export function approveEscalation(answer, questionId, options = {}) {
  const idFactory = options.idFactory || defaultId;
  const now = options.now || new Date().toISOString();
  const after = clone(answer);
  const question = after.questions.find(candidate => candidate.id === questionId);
  const blockId = question?.metadata?.escalationBlockId;
  const block = after.blocks.find(candidate => candidate.id === blockId);
  if (!question || !block) throw new Error('Question not found.');
  const original = after.notes.find(note => note.id === question.metadata.noteId);
  const before = snapshotBlock(block);
  block.status = 'proposed';
  block.history.push({ step: after.step + 1, createdAt: now, ...snapshotBlock(block), causes: [questionId], reason: 'You allowed changes to kept text.' });
  question.status = 'resolved';
  question.answer = 'Changes allowed';
  question.resolvedAt = now;
  if (original) {
    after.notes.push({ ...clone(original), id: idFactory('note'), status: 'pending', createdStep: after.step + 1, createdAt: now, appliedStep: null, escalationOf: original.id });
  }
  after.step += 1;
  after.updatedAt = now;
  const changes = [{ noteId: original?.id || null, noteText: 'You allowed changes', blockId, changeType: 'status', before, after: snapshotBlock(block), reason: 'Kept text was unlocked by you.' }];
  after.versions.push(makeVersion(after, changes, 'Kept text unlocked.', now));
  return after;
}

export function exportChatMarkdown(chat) {
  const lines = [`# ${chat.title}`, ''];
  for (const message of chat.messages) {
    if (message.role === 'user') {
      lines.push('**You**', '', message.text, '');
      continue;
    }
    lines.push('**Sharpen**', '');
    let paragraphGroup = null;
    for (const block of message.blocks) {
      if (block.kind === 'sentence') {
        if (paragraphGroup !== block.group) {
          if (paragraphGroup !== null) lines.push('');
          paragraphGroup = block.group;
        }
        lines.push(`${block.status === 'rejected' ? '~~' : ''}${block.text}${block.status === 'rejected' ? '~~' : ''}`);
      } else {
        paragraphGroup = null;
        if (block.kind === 'heading') {
          const level = Math.min(6, Math.max(1, Number(block.level) || 3));
          lines.push(`${'#'.repeat(level)} ${block.text}`, '');
        } else if (block.kind === 'bullet') lines.push(`- ${block.status === 'rejected' ? '~~' : ''}${block.text}${block.status === 'rejected' ? '~~' : ''}`);
        else {
          let text = block.text;
          if (block.status !== 'rejected' && block.kind === 'code') {
            const fence = '```' + (block.language || '');
            text = fence + '\n' + text + '\n' + fence;
          } else if (block.status !== 'rejected' && block.kind === 'quote') {
            text = text.split('\n').map(line => `> ${line}`).join('\n');
          }
          lines.push(block.status === 'rejected' ? `~~${text.replace(/\n/g, ' ')}~~` : text, '');
        }
      }
      const removed = message.removedRegister?.find(entry => entry.blockId === block.id);
      if (block.status === 'rejected' && removed) lines.push(`  > Removed: ${removed.reason}`);
    }
    lines.push('');
    for (const note of message.notes) lines.push(`> Note: ${note.text}`);
    for (const reply of message.replies) lines.push(`> Follow-up: ${reply.question}`, `> ${reply.answer}`);
    for (const question of message.questions) lines.push(`> Question: ${question.question}${question.answer ? ` — ${question.answer}` : question.status === 'skipped' ? ' — Skipped' : ''}`);
    if (message.notes.length || message.replies.length || message.questions.length) lines.push('');
  }
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

export function isValidChat(value) {
  return Boolean(value && value.schemaVersion === SCHEMA_VERSION && typeof value.id === 'string' && typeof value.title === 'string'
    && Array.isArray(value.messages) && value.messages.every(message => message && typeof message.id === 'string'
      && (message.role === 'user' && typeof message.text === 'string' || message.role === 'assistant' && Array.isArray(message.blocks)
        && Array.isArray(message.notes) && Array.isArray(message.questions) && Array.isArray(message.replies) && Array.isArray(message.versions))));
}
