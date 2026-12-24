export const SCHEMA_VERSION = 1;

export const DEFAULT_SETTINGS = {
  model: 'mistral-large-latest',
  apiRoute: '/api/mistral',
  temperature: 0.2,
  maxTokens: 2400,
  timeoutMs: 45000,
  jsonMode: true,
  generationPrompt: `You bootstrap recommendation-list artifacts for Sharpen. Return only a JSON object with this shape: {"title": string, "items": [{"name": string, "thesis": string, "confidence": number, "dependencies": string[]}], "openQuestions": [{"origin": "needs-user-input" | "needs-research", "claimItemIndex": number, "question": string, "affectedItemIndices": number[]}]}. Each thesis is one falsifiable claim explaining why the item belongs at its rank. Dependencies are the entities, claims, or item references the item relies on. Confidence is from 0 to 1 and is used only to triage uncertainty, never as a guarantee. Ask about resolvable uncertainty instead of guessing. Do not return ids, annotations, a summary, or a ranking; the system derives those.`,
  sharpenPrompt: `You are the scoped writer inside Sharpen's entailment closure. Return only JSON with {"edits": [], "additions": [], "openQuestions": []}. Every edit must be {"itemId": string, "causeAnnotationId": string, "justification": string, "name"?: string, "thesis"?: string, "confidence"?: number, "dependencies"?: string[]}. Every addition must be {"causeAnnotationId": string, "justification": string, "name": string, "thesis": string, "confidence": number, "dependencies": string[], "resurrectionOf"?: string, "resurrectionReason"?: string}. Open questions must be {"origin": "needs-user-input" | "needs-research", "claimItemId": string, "question": string, "affectedItemIds": string[]}. Edit only supplied editableItems. Never edit protectedItems or rejected items. Never change status; the system applies explicit user verdicts. Copy no unsupplied item. Justification must name the dependency chain from the annotation to the change. Add items only when additionsAllowed is true. If an addition overlaps the rejectionRegister, either omit it or supply resurrectionOf and resurrectionReason explaining what changed. Do not regenerate the artifact.`,
  sideQuestionPrompt: `Answer the user's side question using only the supplied target item, current non-rejected artifact items, and applied annotations. Do not use or invent a chat transcript, pending annotations, or other side-question threads. Return only JSON as {"answer": string, "conflicts": [{"annotationId": string, "note": string}]}. Surface any conflict with an applied annotation instead of resolving it silently. Do not rewrite the artifact.`
};

const STATUSES = new Set(['proposed', 'kept', 'rejected']);
const QUESTION_ORIGINS = new Set(['needs-user-input', 'needs-research']);
let fallbackCounter = 0;

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function defaultId(prefix) {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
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

function snapshotItem(item) {
  return {
    name: item.name,
    thesis: item.thesis,
    status: item.status,
    confidence: item.confidence,
    dependencies: clone(item.dependencies)
  };
}

function makeVersion(artifact, diff, note, createdAt, warnings = []) {
  return {
    step: artifact.step,
    createdAt,
    note,
    diff: clone(diff),
    warnings: clone(warnings),
    items: clone(artifact.items),
    annotations: clone(artifact.annotations),
    openQuestions: clone(artifact.openQuestions)
  };
}

export function deriveSynthesis(artifact) {
  const items = artifact.items || [];
  const active = items.filter(item => item.status !== 'rejected');
  const kept = items.filter(item => item.status === 'kept');
  const rejected = items.filter(item => item.status === 'rejected');
  const leader = kept[0] || active[0];
  return [
    {
      id: 'synthesis-summary',
      kind: 'summary',
      derivedFrom: items.map(item => item.id),
      content: `${active.length} active · ${kept.length} kept · ${rejected.length} rejected${leader ? `. Current leader: ${leader.name}` : ''}.`
    },
    {
      id: 'synthesis-ranking',
      kind: 'ranking',
      derivedFrom: active.map(item => item.id),
      content: active.map(item => item.name).join(' → ')
    }
  ];
}

function normalizeQuestion(raw, items, idFactory, index = 0) {
  raw = raw && typeof raw === 'object' ? raw : {};
  const claimItemId = items.some(item => item.id === raw.claimItemId)
    ? raw.claimItemId
    : items[Number.isInteger(raw.claimItemIndex) ? raw.claimItemIndex : 0]?.id || items[0]?.id;
  const affectedItemIds = Array.isArray(raw.affectedItemIds)
    ? raw.affectedItemIds
    : Array.isArray(raw.affectedItemIndices)
      ? raw.affectedItemIndices.map(itemIndex => items[itemIndex]?.id).filter(Boolean)
      : claimItemId ? [claimItemId] : [];
  const validAffected = [...new Set(affectedItemIds.filter(itemId => items.some(item => item.id === itemId)))];
  return {
    id: idFactory(`question-${index + 1}`),
    origin: QUESTION_ORIGINS.has(raw.origin) ? raw.origin : 'needs-user-input',
    claimItemId: claimItemId || null,
    question: cleanText(raw.question, 'What should be clarified?'),
    status: 'open',
    answer: '',
    affectedItemIds: validAffected,
    impact: validAffected.length,
    shaky: false,
    metadata: raw.metadata && typeof raw.metadata === 'object' ? clone(raw.metadata) : {}
  };
}

export function bootstrapArtifact(task, response, options = {}) {
  const idFactory = options.idFactory || defaultId;
  const now = options.now || new Date().toISOString();
  if (!response || !Array.isArray(response.items) || response.items.length === 0) {
    throw new Error('The model response did not contain any items.');
  }
  const items = response.items.slice(0, 100).map((raw, index) => {
    const name = cleanText(raw.name);
    const thesis = cleanText(raw.thesis);
    if (!name || !thesis) throw new Error(`Item ${index + 1} is missing a name or thesis.`);
    const status = STATUSES.has(raw.status) ? raw.status : 'proposed';
    return {
      id: idFactory(`item-${index + 1}`),
      name,
      thesis,
      status,
      confidence: clampConfidence(raw.confidence),
      dependencies: uniqueStrings(raw.dependencies),
      provenance: { createdStep: 0, causes: ['initial-generation'] },
      history: [{ step: 0, createdAt: now, ...snapshotItem({ name, thesis, status, confidence: clampConfidence(raw.confidence), dependencies: uniqueStrings(raw.dependencies) }), causes: ['initial-generation'] }],
      resurfacedAnnotations: []
    };
  });
  const artifact = {
    schemaVersion: SCHEMA_VERSION,
    id: idFactory('artifact'),
    task: cleanText(task),
    title: cleanText(response.title, cleanText(task, 'Untitled artifact')),
    structure: 'list',
    step: 0,
    createdAt: now,
    updatedAt: now,
    items,
    annotations: [],
    openQuestions: Array.isArray(response.openQuestions)
      ? response.openQuestions.slice(0, 40).map((question, index) => normalizeQuestion(question, items, idFactory, index))
      : [],
    sideQuestions: [],
    rejectionRegister: items.filter(item => item.status === 'rejected').map(item => ({
      itemId: item.id,
      name: item.name,
      thesis: item.thesis,
      reason: 'Rejected during generation',
      annotationId: null,
      reacceptedStep: null
    })),
    metrics: { sharpenSteps: 0, blockedResurrections: 0, conservationDrift: 0 },
    synthesis: [],
    versions: []
  };
  artifact.synthesis = deriveSynthesis(artifact);
  artifact.versions.push(makeVersion(artifact, [], 'Initial artifact', now));
  return artifact;
}

export function createDemoArtifact(options = {}) {
  return bootstrapArtifact('Recommend books about behavioral economics', {
    title: 'Behavioral economics: a sharper reading list',
    items: [
      { name: 'Thinking, Fast and Slow', thesis: 'The broadest available map of the biases that a serious behavioral-economics reading list should establish first.', confidence: 0.86, dependencies: ['Kahneman', 'bias framework', 'foundational research'] },
      { name: 'Misbehaving', thesis: 'The clearest bridge from psychological experiments to the development of behavioral economics as a discipline.', confidence: 0.91, dependencies: ['Thaler', 'case studies', 'discipline history'] },
      { name: 'Noise', thesis: 'A necessary companion on variability in judgment for readers who want more than a list of memorable biases.', confidence: 0.78, dependencies: ['Kahneman', 'judgment', 'decision hygiene'] },
      { name: 'The Undoing Project', thesis: 'The strongest narrative account of why the field’s central collaboration and ideas mattered.', confidence: 0.73, dependencies: ['Kahneman', 'Tversky', 'discipline history'] },
      { name: 'Predictably Irrational', thesis: 'An accessible source of classic experiments, useful when the reader prefers memorable cases over formal synthesis.', confidence: 0.69, dependencies: ['Ariely', 'case studies', 'popular experiments'] },
      { name: 'The Why Axis', thesis: 'A case-rich introduction to field experiments and the empirical side of behavioral economics.', confidence: 0.81, dependencies: ['Gneezy', 'List', 'field experiments', 'case studies'] }
    ],
    openQuestions: [
      { origin: 'needs-user-input', claimItemIndex: 0, question: 'Do you prefer theory or case studies?', affectedItemIndices: [0, 1, 2, 3, 4, 5] },
      { origin: 'needs-research', claimItemIndex: 0, question: 'Does the foundational research cited here cover post-2020 work?', affectedItemIndices: [0, 2, 3] }
    ]
  }, options);
}

export function classifyAnnotation(text) {
  const value = cleanText(text).toLowerCase();
  const types = new Set();
  let verdict = null;
  const correction = /\b(correct|correction|edition|year|should be|instead of|not \d{4}|typo|wrong date)\b/.test(value);
  const structure = /\b(split into|make this|make it|table|timeline|hierarchy|chapters|structure)\b/.test(value);
  const direction = /\b(more|less|similar|like this|case studies|shorter|longer|focus|prefer|instead)\b/.test(value);
  const positive = /\b(keep|exactly right|this is right|good choice|yes,? this|more like this)\b/.test(value);
  const negative = /\b(too pop-sci|too popular|skip|reject|remove|not relevant|this is wrong|wrong item|no thanks|bad fit)\b/.test(value);
  if (correction) types.add('correction');
  if (structure) types.add('structure');
  if (direction) types.add('direction');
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

export function classifyIntent({ text, hasArtifact, selectedCount, hasAnchor }) {
  const value = cleanText(text);
  if (!hasArtifact || /^new task\s*:/i.test(value)) return 'new-task';
  const taskLike = /^(recommend|suggest|find|create|plan|compare|give me|i want|i need|show me)\b/i.test(value);
  const feedbackLike = /\b(more|less|shorter|longer|keep|reject|correct|skip)\b/i.test(value);
  if (!selectedCount && taskLike && !feedbackLike) return 'new-task';
  const question = /\?\s*$/.test(value) || /^(what|why|how|who|when|where|which|does|do|can|could|is|are)\b/i.test(value);
  if (question && (selectedCount > 0 || hasAnchor)) return 'side-question';
  if (selectedCount > 0) return 'artifact-feedback';
  if (question) return 'side-question';
  return 'artifact-feedback';
}

export function computeClosure(artifact, annotations) {
  const itemById = new Map(artifact.items.map(item => [item.id, item]));
  const itemIds = new Set();
  const escalationItemIds = new Set();
  const undecided = [];
  let additionAllowed = false;
  let touched = new Set();
  let allowRejected = false;
  const add = itemId => {
    const item = itemById.get(itemId);
    if (item && (item.status !== 'rejected' || allowRejected)) {
      itemIds.add(itemId);
      touched.add(itemId);
    }
  };
  const addDependents = itemId => {
    for (const item of artifact.items) {
      if (item.dependencies.includes(itemId) || item.dependencies.includes(`item:${itemId}`)) add(item.id);
    }
  };
  for (const annotation of annotations) {
    const classification = classifyAnnotation(annotation.text);
    const types = new Set(annotation.types?.length ? annotation.types : classification.types);
    const verdict = annotation.verdict || classification.verdict;
    const targets = (annotation.itemIds || []).filter(itemId => itemById.has(itemId));
    touched = new Set();
    allowRejected = types.has('evaluation') && verdict === 'positive';
    const escalationRisk = types.has('structure') || types.has('correction') || verdict === 'negative' || (types.has('direction') && !targets.length);
    if (types.has('structure')) {
      artifact.items.filter(item => item.status !== 'rejected').forEach(item => add(item.id));
      additionAllowed = true;
    }
    if (types.has('direction')) {
      additionAllowed = true;
      if (targets.length) targets.forEach(add);
      else artifact.items.filter(item => item.status !== 'rejected').forEach(item => add(item.id));
    }
    if (types.has('correction') || types.has('evaluation')) {
      if (!targets.length) {
        undecided.push({
          origin: 'needs-user-input',
          claimItemId: null,
          question: `Which item should “${annotation.text}” apply to?`,
          affectedItemIds: [],
          metadata: { annotationId: annotation.id, undecided: true }
        });
      } else {
        for (const targetId of targets) {
          add(targetId);
          const target = itemById.get(targetId);
          if (types.has('correction')) {
            const targetDependencies = new Set(target.dependencies.map(value => value.toLowerCase()));
            for (const item of artifact.items) {
              if (item.status === 'rejected') continue;
              const sharesDependency = item.dependencies.some(value => targetDependencies.has(value.toLowerCase()));
              const mentioned = item.dependencies.some(value => cleanText(annotation.text).toLowerCase().includes(value.toLowerCase()));
              if (sharesDependency || mentioned) add(item.id);
            }
          }
          if (verdict === 'negative') addDependents(targetId);
        }
      }
    }
    if (escalationRisk) {
      for (const itemId of touched) {
        if (itemById.get(itemId)?.status === 'kept') escalationItemIds.add(itemId);
      }
    }
  }
  return {
    itemIds: [...itemIds],
    additionAllowed,
    escalationItemIds: [...escalationItemIds],
    undecided
  };
}

function contextItem(item) {
  return { id: item.id, ...snapshotItem(item) };
}

export function createSharpenContext(artifact, annotations, closure) {
  const verdictTargetIds = new Set(annotations.filter(annotation => (annotation.types || []).includes('evaluation')).flatMap(annotation => annotation.itemIds || []));
  const closureItems = closure.itemIds.map(itemId => artifact.items.find(item => item.id === itemId)).filter(Boolean);
  return {
    task: artifact.task,
    title: artifact.title,
    structure: artifact.structure,
    editableItems: closureItems.filter(item => item.status === 'proposed' && !verdictTargetIds.has(item.id)).map(contextItem),
    protectedItems: closureItems.filter(item => item.status !== 'rejected' && (item.status === 'kept' || verdictTargetIds.has(item.id))).map(contextItem),
    rejectedItemsExcluded: true,
    annotations: clone(annotations),
    rejectionRegister: clone(artifact.rejectionRegister),
    additionsAllowed: closure.additionAllowed,
    closureItemIds: [...closure.itemIds],
    rules: ['Apply no edit outside closureItemIds', 'Do not regenerate unsupplied content', 'Explicit verdicts are applied by the system', 'Undecidable entailments must become openQuestions']
  };
}

export function createSideQuestionContext(artifact, itemId, question) {
  const target = artifact.items.find(item => item.id === itemId);
  if (!target) throw new Error('Side-question target not found.');
  if (target.status === 'rejected') throw new Error('Rejected items are excluded from side-question context.');
  return {
    targetItem: contextItem(target),
    currentArtifactItems: artifact.items.filter(item => item.status !== 'rejected').map(contextItem),
    appliedAnnotations: clone(artifact.annotations.filter(annotation => annotation.status === 'applied')),
    pendingAnnotationsExcluded: true,
    chatTranscriptExcluded: true,
    otherSideQuestionThreadsExcluded: true,
    question: cleanText(question)
  };
}

function annotationById(artifact, annotationId) {
  return artifact.annotations.find(annotation => annotation.id === annotationId);
}

function addQuestion(artifact, raw, idFactory, index) {
  const question = normalizeQuestion(raw, artifact.items, idFactory, artifact.openQuestions.length + index);
  const duplicate = artifact.openQuestions.some(existing => existing.status === 'open'
    && existing.question === question.question
    && existing.claimItemId === question.claimItemId);
  if (!duplicate) artifact.openQuestions.push(question);
}

function addClosureQuestions(artifact, closure, annotations, idFactory) {
  let index = 0;
  for (const itemId of closure.escalationItemIds) {
    const item = artifact.items.find(candidate => candidate.id === itemId);
    const annotation = annotations.find(candidate => (candidate.itemIds || []).includes(itemId)) || annotations[0];
    if (!item) continue;
    addQuestion(artifact, {
      origin: 'needs-user-input',
      claimItemId: itemId,
      question: `You kept “${item.name}”, but “${annotation?.text || 'this refinement'}” may invalidate its motive. Allow revision?`,
      affectedItemIds: [itemId],
      metadata: { escalationItemId: itemId, annotationId: annotation?.id || null }
    }, idFactory, index++);
  }
  for (const raw of closure.undecided) {
    addQuestion(artifact, raw, idFactory, index++);
  }
}

function markAnnotationsApplied(artifact, annotations, step) {
  const ids = new Set(annotations.map(annotation => annotation.id));
  for (const annotation of artifact.annotations) {
    if (ids.has(annotation.id)) {
      annotation.status = 'applied';
      annotation.appliedStep = step;
    }
  }
}

function flagShakyQuestions(artifact, rejectedItemId) {
  const rejected = artifact.items.find(item => item.id === rejectedItemId);
  for (const question of artifact.openQuestions) {
    if (question.status !== 'open') continue;
    if (question.claimItemId === rejectedItemId || question.affectedItemIds.includes(rejectedItemId)) {
      question.shaky = true;
    }
    if (rejected && question.affectedItemIds.some(itemId => artifact.items.find(item => item.id === itemId)?.dependencies.includes(rejectedItemId))) {
      question.shaky = true;
    }
  }
}

function applyExplicitVerdicts(artifact, annotations, step, createdAt) {
  const diff = [];
  const lockedItemIds = new Set();
  for (const annotation of annotations) {
    const classification = classifyAnnotation(annotation.text);
    const types = new Set(annotation.types?.length ? annotation.types : classification.types);
    const verdict = annotation.verdict || classification.verdict;
    if (!types.has('evaluation') || !verdict) continue;
    for (const itemId of annotation.itemIds || []) {
      const item = artifact.items.find(candidate => candidate.id === itemId);
      if (!item) continue;
      lockedItemIds.add(itemId);
      if (item.status === 'kept' && verdict === 'negative') continue;
      const nextStatus = verdict === 'negative' ? 'rejected' : 'kept';
      if (item.status === nextStatus) continue;
      const before = snapshotItem(item);
      item.status = nextStatus;
      item.provenance.causes.push(annotation.id);
      item.history.push({ step, createdAt, ...snapshotItem(item), causes: [annotation.id], justification: annotation.text });
      if (nextStatus === 'rejected') {
        const existing = artifact.rejectionRegister.find(entry => entry.itemId === itemId);
        if (existing) {
          existing.name = item.name;
          existing.thesis = item.thesis;
          existing.reason = annotation.text;
          existing.annotationId = annotation.id;
          existing.reacceptedStep = null;
        } else {
          artifact.rejectionRegister.push({ itemId, name: item.name, thesis: item.thesis, reason: annotation.text, annotationId: annotation.id, reacceptedStep: null });
        }
        flagShakyQuestions(artifact, itemId);
      } else {
        const registerEntry = artifact.rejectionRegister.find(entry => entry.itemId === itemId);
        if (registerEntry) registerEntry.reacceptedStep = step;
      }
      diff.push({
        causeAnnotationId: annotation.id,
        causeText: annotation.text,
        itemId,
        changeType: 'status',
        before,
        after: snapshotItem(item),
        justification: `Explicit ${verdict} verdict applied by the system.`
      });
    }
  }
  return { diff, lockedItemIds };
}

function rejectionOverlap(artifact, addition) {
  return artifact.rejectionRegister.find(entry => {
    if (entry.reacceptedStep !== null && entry.reacceptedStep !== undefined) return false;
    return overlapScore(entry.name, addition.name) >= 0.6 || overlapScore(entry.thesis, addition.thesis) >= 0.75;
  });
}

function assertConservation(before, after, closure, annotations) {
  const closureIds = new Set(closure.itemIds);
  const afterById = new Map(after.items.map(item => [item.id, item]));
  for (const original of before.items) {
    const current = afterById.get(original.id);
    if (!current) throw new Error('Conservation failed: an item was deleted.');
    if (!closureIds.has(original.id) && JSON.stringify(original) !== JSON.stringify(current)) {
      throw new Error(`Conservation failed: ${original.id} changed outside the closure.`);
    }
    if (original.status === 'kept' && JSON.stringify(original) !== JSON.stringify(current)) {
      throw new Error(`Conservation failed: kept item ${original.id} changed without escalation.`);
    }
    if (original.status === 'rejected' && JSON.stringify(original) !== JSON.stringify(current)) {
      const explicitlyReaccepted = annotations.some(annotation => annotation.verdict === 'positive' && (annotation.itemIds || []).includes(original.id));
      if (!explicitlyReaccepted) throw new Error(`Conservation failed: rejected item ${original.id} changed.`);
    }
  }
}

export function sharpenWithoutAnnotations(artifact) {
  return {
    artifact,
    diff: [],
    closure: { itemIds: [], additionAllowed: false, escalationItemIds: [], undecided: [] },
    warnings: [],
    metrics: { blockedResurrections: 0, conservationDrift: 0 }
  };
}

export function applyEmptyRefinement(artifact, annotations, closure, options = {}) {
  if (!annotations.length) return sharpenWithoutAnnotations(artifact);
  const idFactory = options.idFactory || defaultId;
  const now = options.now || new Date().toISOString();
  const after = clone(artifact);
  after.step += 1;
  after.updatedAt = now;
  const explicit = applyExplicitVerdicts(after, annotations, after.step, now);
  addClosureQuestions(after, closure, annotations, idFactory);
  markAnnotationsApplied(after, annotations, after.step);
  after.metrics.sharpenSteps += 1;
  after.synthesis = deriveSynthesis(after);
  const note = explicit.diff.length
    ? 'Explicit verdicts applied locally; no model edits were required.'
    : closure.itemIds.length ? 'No model edits were required.' : 'Why nothing changed: the annotations produced an empty entailment closure.';
  after.versions.push(makeVersion(after, explicit.diff, note, now));
  assertConservation(artifact, after, closure, annotations);
  return { artifact: after, diff: explicit.diff, closure, warnings: [], metrics: { blockedResurrections: 0, conservationDrift: 0 } };
}

export function applySharpenResponse(artifact, annotations, response, closure, options = {}) {
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    throw new Error('Sharpen returned an invalid response envelope.');
  }
  if (response.edits !== undefined && !Array.isArray(response.edits)) throw new Error('Sharpen edits must be an array.');
  if (response.additions !== undefined && !Array.isArray(response.additions)) throw new Error('Sharpen additions must be an array.');
  const idFactory = options.idFactory || defaultId;
  const now = options.now || new Date().toISOString();
  const before = clone(artifact);
  const after = clone(artifact);
  const warnings = [];
  after.step += 1;
  after.updatedAt = now;
  const explicit = applyExplicitVerdicts(after, annotations, after.step, now);
  const diff = [...explicit.diff];
  const annotationIds = new Set(annotations.map(annotation => annotation.id));
  const closureIds = new Set(closure.itemIds);
  const edits = response.edits || [];
  if (edits.length > 100) throw new Error('Sharpen returned too many edits.');
  for (const edit of edits) {
    if (!closureIds.has(edit.itemId)) throw new Error(`Scope violation: ${edit.itemId} is outside the entailment closure.`);
    if (!annotationIds.has(edit.causeAnnotationId)) throw new Error(`Edit ${edit.itemId} has no valid cause annotation.`);
    if (!cleanText(edit.justification)) throw new Error(`Edit ${edit.itemId} has no justification chain.`);
    const item = after.items.find(candidate => candidate.id === edit.itemId);
    if (!item) throw new Error(`Edit references unknown item ${edit.itemId}.`);
    if (explicit.lockedItemIds.has(item.id) || item.status === 'kept' || item.status === 'rejected') {
      warnings.push(`Blocked a model edit to ${item.name} because the system protects that item.`);
      continue;
    }
    const previous = snapshotItem(item);
    if (edit.name !== undefined) {
      if (!cleanText(edit.name)) throw new Error(`Edit ${item.id} has an empty name.`);
      item.name = cleanText(edit.name);
    }
    if (edit.thesis !== undefined) {
      if (!cleanText(edit.thesis)) throw new Error(`Edit ${item.id} has an empty thesis.`);
      item.thesis = cleanText(edit.thesis);
    }
    if (edit.confidence !== undefined) item.confidence = clampConfidence(edit.confidence);
    if (edit.dependencies !== undefined) item.dependencies = uniqueStrings(edit.dependencies);
    item.provenance.causes.push(edit.causeAnnotationId);
    item.history.push({ step: after.step, createdAt: now, ...snapshotItem(item), causes: [edit.causeAnnotationId], justification: cleanText(edit.justification) });
    const rewrite = previous.name !== item.name || overlapScore(previous.thesis, item.thesis) < 0.55;
    if (rewrite) {
      item.resurfacedAnnotations = artifact.annotations
        .filter(annotation => annotation.status === 'applied' && (annotation.itemIds || []).includes(item.id))
        .slice(-5)
        .map(annotation => ({ id: annotation.id, text: annotation.text, types: annotation.types }));
    }
    const cause = annotationById(artifact, edit.causeAnnotationId);
    diff.push({
      causeAnnotationId: edit.causeAnnotationId,
      causeText: cause?.text || 'Sharpen annotation',
      itemId: item.id,
      changeType: rewrite ? 'rewrite' : 'edit',
      before: previous,
      after: snapshotItem(item),
      justification: cleanText(edit.justification)
    });
  }
  const additions = response.additions || [];
  if (additions.length > 50) throw new Error('Sharpen returned too many additions.');
  let blockedResurrections = 0;
  for (const addition of additions) {
    if (!closure.additionAllowed) throw new Error('Scope violation: additions were not entailed by the annotations.');
    if (!annotationIds.has(addition.causeAnnotationId)) throw new Error('An addition has no valid cause annotation.');
    if (!cleanText(addition.justification) || !cleanText(addition.name) || !cleanText(addition.thesis)) {
      throw new Error('An addition is missing its name, thesis, or justification chain.');
    }
    const overlap = rejectionOverlap(after, addition);
    if (overlap) {
      const validResurrection = addition.resurrectionOf === overlap.itemId && cleanText(addition.resurrectionReason);
      if (!validResurrection) {
        blockedResurrections += 1;
        warnings.push(`Blocked “${cleanText(addition.name)}” because it overlaps a rejected item and has no explicit resurrection argument.`);
        continue;
      }
    }
    const item = {
      id: idFactory('item'),
      name: cleanText(addition.name),
      thesis: cleanText(addition.thesis),
      status: 'proposed',
      confidence: clampConfidence(addition.confidence),
      dependencies: uniqueStrings(addition.dependencies),
      provenance: { createdStep: after.step, causes: [addition.causeAnnotationId, ...(overlap ? [`resurrection:${overlap.itemId}`] : [])] },
      history: [],
      resurfacedAnnotations: []
    };
    item.history.push({ step: after.step, createdAt: now, ...snapshotItem(item), causes: item.provenance.causes, justification: cleanText(addition.justification) });
    after.items.push(item);
    const cause = annotationById(artifact, addition.causeAnnotationId);
    diff.push({
      causeAnnotationId: addition.causeAnnotationId,
      causeText: cause?.text || 'Sharpen annotation',
      itemId: item.id,
      changeType: overlap ? 'resurrection' : 'addition',
      before: null,
      after: snapshotItem(item),
      justification: overlap ? cleanText(addition.resurrectionReason) : cleanText(addition.justification)
    });
  }
  if (Array.isArray(response.openQuestions)) {
    response.openQuestions.slice(0, 40).forEach((question, index) => addQuestion(after, question, idFactory, index));
  }
  addClosureQuestions(after, closure, annotations, idFactory);
  markAnnotationsApplied(after, annotations, after.step);
  after.metrics.sharpenSteps += 1;
  after.metrics.blockedResurrections += blockedResurrections;
  after.synthesis = deriveSynthesis(after);
  assertConservation(before, after, closure, annotations);
  after.versions.push(makeVersion(after, diff, diff.length ? 'Scoped refinement applied.' : 'Why nothing changed: no entailed item edits were required.', now, warnings));
  return { artifact: after, diff, closure, warnings, metrics: { blockedResurrections, conservationDrift: 0 } };
}

export function answerOpenQuestion(artifact, questionId, answer, options = {}) {
  const now = options.now || new Date().toISOString();
  const after = clone(artifact);
  const question = after.openQuestions.find(candidate => candidate.id === questionId);
  if (!question) throw new Error('Open question not found.');
  if (!cleanText(answer)) throw new Error('An answer is required.');
  question.status = 'resolved';
  question.answer = cleanText(answer);
  question.resolvedAt = now;
  after.step += 1;
  after.updatedAt = now;
  const diff = [{ causeAnnotationId: null, causeText: 'Open question answered in place', changeType: 'answer', questionId, before: null, after: { answer: question.answer }, justification: 'Immediate user-input resolution.' }];
  after.versions.push(makeVersion(after, diff, 'Open question resolved by the user.', now));
  return after;
}

export function markQuestionUnresolved(artifact, questionId, options = {}) {
  const now = options.now || new Date().toISOString();
  const after = clone(artifact);
  const question = after.openQuestions.find(candidate => candidate.id === questionId);
  if (!question) throw new Error('Open question not found.');
  question.status = 'unresolved';
  question.residualUncertainty = 'low confidence';
  question.resolvedAt = now;
  after.updatedAt = now;
  return after;
}

export function addSideQuestion(artifact, itemId, question, answer, conflicts = [], options = {}) {
  const idFactory = options.idFactory || defaultId;
  const now = options.now || new Date().toISOString();
  if (!artifact.items.some(item => item.id === itemId)) throw new Error('Side-question target not found.');
  const after = clone(artifact);
  after.sideQuestions.push({
    id: idFactory('side-question'),
    itemId,
    question: cleanText(question),
    answer: cleanText(answer),
    conflicts: Array.isArray(conflicts) ? clone(conflicts).slice(0, 10) : [],
    createdAt: now
  });
  after.updatedAt = now;
  return after;
}

export function moveSideQuestion(artifact, sideQuestionId, itemId) {
  const after = clone(artifact);
  const sideQuestion = after.sideQuestions.find(candidate => candidate.id === sideQuestionId);
  if (!sideQuestion || !after.items.some(item => item.id === itemId)) throw new Error('Unable to move side question.');
  sideQuestion.itemId = itemId;
  return after;
}

export function approveEscalation(artifact, questionId, options = {}) {
  const idFactory = options.idFactory || defaultId;
  const now = options.now || new Date().toISOString();
  const after = clone(artifact);
  const question = after.openQuestions.find(candidate => candidate.id === questionId);
  const itemId = question?.metadata?.escalationItemId;
  const item = after.items.find(candidate => candidate.id === itemId);
  if (!question || !item) throw new Error('Escalation question not found.');
  const original = after.annotations.find(annotation => annotation.id === question.metadata.annotationId);
  const before = snapshotItem(item);
  item.status = 'proposed';
  item.history.push({ step: after.step + 1, createdAt: now, ...snapshotItem(item), causes: [questionId], justification: 'User explicitly allowed revision of a kept item.' });
  question.status = 'resolved';
  question.answer = 'Revision allowed';
  question.resolvedAt = now;
  if (original) {
    after.annotations.push({
      ...clone(original),
      id: idFactory('annotation'),
      status: 'pending',
      createdStep: after.step + 1,
      createdAt: now,
      appliedStep: null,
      escalationOf: original.id
    });
  }
  after.step += 1;
  after.updatedAt = now;
  after.synthesis = deriveSynthesis(after);
  const diff = [{ causeAnnotationId: original?.id || null, causeText: 'User allowed revision of a kept item', changeType: 'status', itemId, before, after: snapshotItem(item), justification: 'Explicit escalation approval.' }];
  after.versions.push(makeVersion(after, diff, 'Kept item unlocked by the user.', now));
  return after;
}

export function exportMarkdown(artifact) {
  const lines = [`# ${artifact.title}`, '', `Task: ${artifact.task}`, '', `Structure: ${artifact.structure} · Revision: ${artifact.step}`, ''];
  const summary = artifact.synthesis.find(element => element.kind === 'summary');
  if (summary) lines.push(`> ${summary.content}`, '');
  artifact.items.forEach((item, index) => {
    lines.push(`${index + 1}. **${item.name}** — ${item.status}`, `   - Thesis: ${item.thesis}`, `   - Dependencies: ${item.dependencies.join(', ') || 'none declared'}`);
    const annotations = artifact.annotations.filter(annotation => (annotation.itemIds || []).includes(item.id));
    if (annotations.length) lines.push(`   - Annotations: ${annotations.map(annotation => `${annotation.text} (${annotation.status})`).join('; ')}`);
    const registerEntry = artifact.rejectionRegister.find(entry => entry.itemId === item.id);
    if (item.status === 'rejected' && registerEntry) lines.push(`   - Rejection reason: ${registerEntry.reason}`);
    const sideQuestions = artifact.sideQuestions.filter(question => question.itemId === item.id);
    for (const question of sideQuestions) lines.push(`   - Side question: ${question.question} ${question.answer}`);
    if (item.history.length > 1) {
      lines.push('   - History:');
      item.history.forEach(entry => lines.push(`     - Step ${entry.step}: ${entry.thesis}`));
    }
    lines.push('');
  });
  if (artifact.openQuestions.length) {
    lines.push('## Open questions', '');
    artifact.openQuestions.forEach(question => lines.push(`- [${question.status}] ${question.question}${question.answer ? ` — ${question.answer}` : ''} (affects ${question.impact} items)`));
    lines.push('');
  }
  lines.push('## Refinement history', '');
  artifact.versions.forEach(version => lines.push(`- Step ${version.step}: ${version.note} (${version.diff.length} changes)`));
  return `${lines.join('\n').trim()}\n`;
}

export function isValidArtifact(value) {
  return Boolean(value && value.schemaVersion === SCHEMA_VERSION && typeof value.id === 'string'
    && typeof value.title === 'string' && Array.isArray(value.items) && Array.isArray(value.annotations)
    && Array.isArray(value.openQuestions) && Array.isArray(value.versions) && Array.isArray(value.sideQuestions));
}
