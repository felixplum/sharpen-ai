import {
  DEFAULT_SETTINGS,
  SCHEMA_VERSION,
  addSideQuestion,
  answerOpenQuestion,
  applyEmptyRefinement,
  applySharpenResponse,
  approveEscalation,
  bootstrapArtifact,
  classifyAnnotation,
  classifyIntent,
  computeClosure,
  createDemoArtifact,
  createSharpenContext,
  createSideQuestionContext,
  deriveSynthesis,
  exportMarkdown,
  isValidArtifact,
  markQuestionUnresolved,
  moveSideQuestion,
  sharpenWithoutAnnotations
} from './core.js';
import { extractMessageContent, parseJsonContent, requestMistral } from './mistral.js';

const STATE_KEY = 'sharpen.state.v1';
const SETTINGS_KEY = 'sharpen.settings.v1';
const storage = typeof localStorage === 'undefined' ? null : localStorage;

function emptyState() {
  return { schemaVersion: SCHEMA_VERSION, artifacts: [], activeArtifactId: null, convergence: {}, lastSelected: {}, lastDiff: null };
}

function loadState() {
  if (!storage) return emptyState();
  try {
    const parsed = JSON.parse(storage.getItem(STATE_KEY) || 'null');
    if (!parsed || parsed.schemaVersion !== SCHEMA_VERSION || !Array.isArray(parsed.artifacts)) return emptyState();
    const artifacts = parsed.artifacts.filter(isValidArtifact);
    return {
      schemaVersion: SCHEMA_VERSION,
      artifacts,
      activeArtifactId: artifacts.some(artifact => artifact.id === parsed.activeArtifactId) ? parsed.activeArtifactId : null,
      convergence: parsed.convergence && typeof parsed.convergence === 'object' ? parsed.convergence : {},
      lastSelected: parsed.lastSelected && typeof parsed.lastSelected === 'object' ? parsed.lastSelected : {},
      lastDiff: parsed.lastDiff && typeof parsed.lastDiff === 'object' ? parsed.lastDiff : null
    };
  } catch {
    return emptyState();
  }
}

function sanitizeSettings(candidate) {
  const merged = { ...DEFAULT_SETTINGS, ...(candidate && typeof candidate === 'object' ? candidate : {}) };
  const numberOr = (value, fallback, minimum, maximum) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(maximum, Math.max(minimum, number)) : fallback;
  };
  return {
    model: typeof merged.model === 'string' && /^[a-zA-Z0-9._-]{1,120}$/.test(merged.model) ? merged.model : DEFAULT_SETTINGS.model,
    apiRoute: typeof merged.apiRoute === 'string' && /^\/(?!\/)/.test(merged.apiRoute) ? merged.apiRoute : DEFAULT_SETTINGS.apiRoute,
    temperature: numberOr(merged.temperature, DEFAULT_SETTINGS.temperature, 0, 1.5),
    maxTokens: Math.round(numberOr(merged.maxTokens, DEFAULT_SETTINGS.maxTokens, 1, 8192)),
    timeoutMs: Math.round(numberOr(merged.timeoutMs, DEFAULT_SETTINGS.timeoutMs, 1000, 120000)),
    jsonMode: Boolean(merged.jsonMode),
    generationPrompt: typeof merged.generationPrompt === 'string' && merged.generationPrompt.trim() ? merged.generationPrompt : DEFAULT_SETTINGS.generationPrompt,
    sharpenPrompt: typeof merged.sharpenPrompt === 'string' && merged.sharpenPrompt.trim() ? merged.sharpenPrompt : DEFAULT_SETTINGS.sharpenPrompt,
    sideQuestionPrompt: typeof merged.sideQuestionPrompt === 'string' && merged.sideQuestionPrompt.trim() ? merged.sideQuestionPrompt : DEFAULT_SETTINGS.sideQuestionPrompt
  };
}

function loadSettings() {
  if (!storage) return { ...DEFAULT_SETTINGS };
  try {
    return sanitizeSettings(JSON.parse(storage.getItem(SETTINGS_KEY) || 'null'));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

let state = loadState();
let settings = loadSettings();
let selected = new Set();
let composerOverride = null;
let busy = false;
let dragState = null;
let suppressClick = false;
let sideQuestionDragId = null;
let toastTimer = null;

const byId = id => document.getElementById(id);
const activeArtifact = () => state.artifacts.find(artifact => artifact.id === state.activeArtifactId) || null;

function uid(prefix) {
  return `${prefix}-${globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function formatDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Unknown time';
  return `${new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(date)} UTC`;
}

function saveState() {
  if (!storage) return;
  try {
    storage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    showNotice('Local storage is full or unavailable. Export your artifact before closing this tab.', 'error');
  }
}

function saveSettings() {
  if (!storage) return;
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    showNotice('Settings could not be saved to local storage.', 'error');
  }
}

function commitArtifact(next) {
  const index = state.artifacts.findIndex(artifact => artifact.id === next.id);
  if (index === -1) state.artifacts.unshift(next);
  else state.artifacts[index] = next;
  state.activeArtifactId = next.id;
}

function convergenceFor(artifactId) {
  return state.convergence[artifactId] || { emptyStreak: 0 };
}

function showNotice(message, type = '', actions = '') {
  byId('notice-region').innerHTML = `<div class="notice ${escapeHtml(type)}"><span>${escapeHtml(message)}</span><span class="notice-actions">${actions}<button class="icon-button" type="button" data-action="dismiss-notice" aria-label="Dismiss notification">×</button></span></div>`;
}

function clearNotice() {
  byId('notice-region').innerHTML = '';
}

function toast(message) {
  const element = byId('toast');
  element.textContent = message;
  element.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { element.hidden = true; }, 3600);
}

function setBusy(value, label = '') {
  busy = value;
  byId('busy-label').textContent = label;
  byId('composer-submit').disabled = value;
  byId('sharpen-button').disabled = value || !activeArtifact();
  byId('composer-input').disabled = value;
  document.querySelectorAll('[data-action="load-demo"]').forEach(button => { button.disabled = value; });
}

function render() {
  const artifact = activeArtifact();
  byId('empty-state').hidden = Boolean(artifact);
  byId('workspace').hidden = !artifact;
  byId('export-button').disabled = !artifact;
  byId('sharpen-button').disabled = busy || !artifact;
  const convergence = artifact ? convergenceFor(artifact.id) : { emptyStreak: 0 };
  byId('settled-badge').hidden = !artifact || convergence.emptyStreak < 2;
  if (artifact) {
    renderArtifact(artifact);
    renderQuestions(artifact);
    renderHistory(artifact);
    renderDiff(artifact);
  }
  renderArtifactIndex();
  renderComposerContext();
  setBusy(busy, byId('busy-label').textContent);
}

function renderArtifact(artifact) {
  byId('artifact-title').textContent = artifact.title;
  byId('artifact-task').textContent = artifact.task;
  byId('artifact-step').textContent = artifact.step;
  byId('artifact-structure').textContent = artifact.structure;
  const synthesis = deriveSynthesis(artifact).find(element => element.kind === 'summary');
  byId('synthesis-summary').textContent = synthesis.content;
  const convergence = convergenceFor(artifact.id);
  byId('convergence-note').textContent = convergence.emptyStreak >= 2
    ? 'Settled after two consecutive empty closures. Any new annotation re-arms refinement.'
    : `Empty-closure streak: ${convergence.emptyStreak}/2. New annotations reset it.`;
  const validSelected = new Set([...selected].filter(itemId => artifact.items.some(item => item.id === itemId)));
  selected = validSelected;
  byId('artifact-items').innerHTML = artifact.items.map((item, index) => renderItem(artifact, item, index)).join('');
  const pending = artifact.annotations.filter(annotation => annotation.status === 'pending');
  byId('pending-section').hidden = pending.length === 0;
  byId('pending-annotations').innerHTML = pending.map(annotation => `
    <span class="annotation-chip" title="${escapeHtml(annotation.types.join(', '))}">
      <span>${escapeHtml(annotation.text)}</span>
      <button type="button" data-action="remove-annotation" data-annotation-id="${escapeHtml(annotation.id)}" aria-label="Remove pending annotation">×</button>
    </span>`).join('');
  updateSelectionClasses();
}

function renderItem(artifact, item, index) {
  const linkedQuestions = artifact.openQuestions.filter(question => question.status === 'open'
    && (question.claimItemId === item.id || question.affectedItemIds.includes(item.id)));
  const showConfidence = linkedQuestions.length > 0;
  const registerEntry = artifact.rejectionRegister.find(entry => entry.itemId === item.id);
  const sideQuestions = artifact.sideQuestions.filter(question => question.itemId === item.id);
  const selectedClass = selected.has(item.id) ? 'selected' : '';
  return `
    <article class="item-card ${escapeHtml(item.status)} ${selectedClass}" data-item-id="${escapeHtml(item.id)}" tabindex="0" aria-label="${escapeHtml(item.name)}, ${escapeHtml(item.status)}">
      <div class="item-main">
        <span class="item-rank">${String(index + 1).padStart(2, '0')}</span>
        <div>
          <div class="item-title-row">
            <h3>${escapeHtml(item.name)}</h3>
            <span class="status-badge ${escapeHtml(item.status)}">${escapeHtml(item.status === 'kept' ? 'kept · frozen' : item.status)}</span>
          </div>
          <p class="item-thesis">${escapeHtml(item.thesis)}</p>
          <div class="dependency-list" aria-label="Declared dependencies">
            ${item.dependencies.length ? item.dependencies.map(dependency => `<span class="dependency">${escapeHtml(dependency)}</span>`).join('') : '<span class="dependency">no dependencies declared</span>'}
          </div>
          ${showConfidence ? `<button class="confidence-button" type="button" data-action="focus-questions" data-item-id="${escapeHtml(item.id)}" title="Model-reported confidence is used only to trigger and rank questions">
            <span class="confidence-track"><span class="confidence-fill" style="width:${Math.round(item.confidence * 100)}%"></span></span>
            Weak spot · ${linkedQuestions.length} linked question${linkedQuestions.length === 1 ? '' : 's'}
          </button>` : ''}
          ${item.status === 'rejected' && registerEntry ? `<div class="rejection-reason"><strong>Rejected:</strong> ${escapeHtml(registerEntry.reason)}</div>` : ''}
          ${item.resurfacedAnnotations.length ? `<div class="resurfaced"><p><strong>Major rewrite:</strong> re-confirm your earlier feedback.</p><div class="resurfaced-list">${item.resurfacedAnnotations.map(annotation => `
            <span class="annotation-chip"><span>${escapeHtml(annotation.text)}</span></span>
            <button class="button quiet" type="button" data-action="resurface" data-item-id="${escapeHtml(item.id)}" data-annotation-id="${escapeHtml(annotation.id)}" data-verdict="positive">Keep</button>
            <button class="button quiet" type="button" data-action="resurface" data-item-id="${escapeHtml(item.id)}" data-annotation-id="${escapeHtml(annotation.id)}" data-verdict="negative">Reject</button>`).join('')}</div></div>` : ''}
          <div class="item-actions">
            <button class="button quiet" type="button" data-action="quick-annotation" data-item-id="${escapeHtml(item.id)}" data-preset="keep" ${item.status === 'kept' ? 'disabled' : ''}>${item.status === 'rejected' ? 'Re-accept' : 'Keep'}</button>
            <button class="button quiet" type="button" data-action="prepare-annotation" data-item-id="${escapeHtml(item.id)}" data-mode="reject" ${item.status === 'rejected' ? 'disabled' : ''}>Reject…</button>
            <button class="button quiet" type="button" data-action="prepare-annotation" data-item-id="${escapeHtml(item.id)}" data-mode="correction">Correct…</button>
            <button class="button quiet" type="button" data-action="quick-annotation" data-item-id="${escapeHtml(item.id)}" data-preset="more">More like this</button>
          </div>
          <details class="side-questions">
            <summary>Side questions (${sideQuestions.length}) · item history (${item.history.length})</summary>
            <button class="text-button" type="button" data-action="ask-about" data-item-id="${escapeHtml(item.id)}">Ask about this item</button>
            ${sideQuestions.map(question => `<div class="side-question-card" draggable="true" data-side-question-id="${escapeHtml(question.id)}">
              <p><strong>Q:</strong> ${escapeHtml(question.question)}</p>
              <p class="answer"><strong>A:</strong> ${escapeHtml(question.answer)}</p>
              ${question.conflicts.map(conflict => `<div class="conflict-note">Conflict with “${escapeHtml(artifact.annotations.find(annotation => annotation.id === conflict.annotationId)?.text || conflict.annotationId)}”: ${escapeHtml(conflict.note)}</div>`).join('')}
              <button class="text-button" type="button" data-action="fold-side-question" data-side-question-id="${escapeHtml(question.id)}">Fold answer into next Sharpen</button>
            </div>`).join('')}
            <div class="version-detail">${item.history.slice().reverse().map(entry => `<p>Step ${entry.step} · ${escapeHtml(entry.status)}: ${escapeHtml(entry.thesis)}</p>`).join('')}</div>
          </details>
        </div>
      </div>
    </article>`;
}

function renderQuestions(artifact) {
  const sorted = artifact.openQuestions.slice().sort((a, b) => {
    const statusDifference = (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1);
    return statusDifference || b.impact - a.impact;
  });
  const openCount = artifact.openQuestions.filter(question => question.status === 'open').length;
  byId('question-count').textContent = openCount;
  byId('open-questions').innerHTML = sorted.length ? sorted.map(question => `
    <article id="question-${escapeHtml(question.id)}" class="question-card ${escapeHtml(question.status)}" data-question-id="${escapeHtml(question.id)}" tabindex="0">
      <div class="question-topline">
        <span class="question-origin">${question.origin === 'needs-research' ? 'Needs research' : 'Needs your input'}</span>
        <span class="impact-badge">affects ${question.impact} item${question.impact === 1 ? '' : 's'}</span>
      </div>
      <p>${escapeHtml(question.question)}</p>
      ${question.shaky ? '<p class="shaky-note">Shaky: this question depended on a rejected item.</p>' : ''}
      ${question.status === 'resolved' ? `<div class="question-answer">${escapeHtml(question.answer)}</div>` : ''}
      ${question.status === 'unresolved' ? '<div class="question-answer">Unresolved · low confidence</div>' : ''}
      ${question.status === 'open' ? `
        ${question.metadata.escalationItemId ? `<div class="question-actions"><button class="button secondary" type="button" data-action="approve-escalation" data-question-id="${escapeHtml(question.id)}">Allow revision</button></div>` : ''}
        ${question.origin === 'needs-research' ? '<p class="panel-intro">The web-research loop is P1. Mark this unresolved or provide a manual answer.</p>' : ''}
        <form class="inline-form question-answer-form" data-question-id="${escapeHtml(question.id)}">
          <label class="sr-only" for="answer-${escapeHtml(question.id)}">Answer this question</label>
          <textarea id="answer-${escapeHtml(question.id)}" name="answer" rows="2" placeholder="${question.origin === 'needs-research' ? 'Manual answer…' : 'Answer in place…'}" required></textarea>
          <button class="button quiet" type="submit">Resolve locally</button>
        </form>
        ${question.origin === 'needs-research' ? `<div class="question-actions"><button class="button quiet" type="button" data-action="unresolved-question" data-question-id="${escapeHtml(question.id)}">Mark unresolved</button></div>` : ''}` : ''}
    </article>`).join('') : '<div class="empty-note">No open questions. Uncertainty that needs resolution will appear here.</div>';
}

function renderHistory(artifact) {
  byId('version-history').innerHTML = artifact.versions.slice().reverse().map(version => `
    <details class="version-item">
      <summary><span>Step ${version.step} · ${version.diff.length} change${version.diff.length === 1 ? '' : 's'}</span><span>${escapeHtml(formatDate(version.createdAt))}</span></summary>
      <div class="version-detail">
        <p>${escapeHtml(version.note)}</p>
        ${version.warnings.length ? `<ul class="warning-list">${version.warnings.map(warning => `<li>${escapeHtml(warning)}</li>`).join('')}</ul>` : ''}
        ${version.diff.length ? version.diff.map(entry => `<p>${escapeHtml(entry.changeType)} · ${escapeHtml(entry.causeText)}</p>`).join('') : '<p>No item diff.</p>'}
      </div>
    </details>`).join('');
}

function renderDiff(artifact) {
  const panel = byId('diff-panel');
  if (!state.lastDiff || state.lastDiff.artifactId !== artifact.id) {
    panel.hidden = true;
    return;
  }
  const version = artifact.versions.find(candidate => candidate.step === state.lastDiff.step);
  if (!version) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  const groups = new Map();
  for (const entry of version.diff) {
    const key = entry.causeAnnotationId || entry.causeText;
    if (!groups.has(key)) groups.set(key, { cause: entry.causeText, entries: [] });
    groups.get(key).entries.push(entry);
  }
  byId('diff-content').innerHTML = `${groups.size ? [...groups.values()].map(group => `
    <section class="diff-cause">
      <h3>Because of “${escapeHtml(group.cause)}”</h3>
      ${group.entries.map(entry => {
        const item = artifact.items.find(candidate => candidate.id === entry.itemId);
        const name = item?.name || entry.after?.name || entry.before?.name || 'Open question';
        return `<div class="diff-entry">
          <span class="diff-type">${escapeHtml(entry.changeType)}</span>
          <div><p><strong>${escapeHtml(name)}</strong></p>
          ${entry.before?.thesis ? `<p class="diff-before">${escapeHtml(entry.before.thesis)}</p>` : ''}
          ${entry.after?.thesis ? `<p class="diff-after">${escapeHtml(entry.after.thesis)}</p>` : ''}
          ${entry.after?.answer ? `<p class="diff-after">${escapeHtml(entry.after.answer)}</p>` : ''}
          <p class="diff-justification">${escapeHtml(entry.justification)}</p></div>
        </div>`;
      }).join('')}
    </section>`).join('') : `<div class="empty-note">${escapeHtml(version.note)} The item store is byte-identical.</div>`}
    ${version.warnings.length ? `<ul class="warning-list">${version.warnings.map(warning => `<li>${escapeHtml(warning)}</li>`).join('')}</ul>` : ''}`;
}

function renderArtifactIndex() {
  byId('artifact-index-list').innerHTML = state.artifacts.length ? state.artifacts.map(artifact => `
    <article class="artifact-index-item ${artifact.id === state.activeArtifactId ? 'active' : ''}">
      <div><strong>${escapeHtml(artifact.title)}</strong><p>Revision ${artifact.step} · ${artifact.items.length} items · ${escapeHtml(formatDate(artifact.updatedAt))}</p></div>
      <div class="artifact-index-actions">
        <button class="button quiet" type="button" data-action="switch-artifact" data-artifact-id="${escapeHtml(artifact.id)}">Open</button>
        <button class="button danger" type="button" data-action="delete-artifact" data-artifact-id="${escapeHtml(artifact.id)}">Delete</button>
      </div>
    </article>`).join('') : '<div class="empty-note">No artifacts yet. Create one or load the demo.</div>';
}

function currentIntent() {
  const artifact = activeArtifact();
  const anchor = artifact ? [...selected][0] || state.lastSelected[artifact.id] : null;
  return composerOverride?.intent || classifyIntent({
    text: byId('composer-input').value,
    hasArtifact: Boolean(artifact),
    selectedCount: selected.size,
    hasAnchor: Boolean(anchor)
  });
}

function renderComposerContext() {
  const artifact = activeArtifact();
  const intent = currentIntent();
  const input = byId('composer-input');
  const routes = {
    'new-task': ['New task', 'Describe a recommendation list you want to create.', 'Create artifact'],
    'artifact-feedback': ['Artifact feedback', selected.size ? `Annotation for ${selected.size} selected item${selected.size === 1 ? '' : 's'}; pending until Sharpen.` : 'Artifact-level direction; pending until Sharpen.', 'Add annotation'],
    'side-question': ['Side question', 'Artifact-aware and annotation-isolated; the artifact will not be rewritten.', 'Ask']
  };
  if (composerOverride?.mode === 'reject') {
    byId('route-label').textContent = 'Rejection · reason required';
    byId('composer-hint').textContent = 'The reason is stored in the rejection register.';
    byId('composer-submit').textContent = 'Add rejection';
    input.placeholder = 'Why is this item wrong or irrelevant?';
    return;
  }
  if (composerOverride?.mode === 'correction') {
    byId('route-label').textContent = 'Correction';
    byId('composer-hint').textContent = 'Fixes the selected item only unless dependencies entail more.';
    byId('composer-submit').textContent = 'Add correction';
    input.placeholder = 'The edition is 2019, not 2021…';
    return;
  }
  const route = routes[intent] || routes['artifact-feedback'];
  byId('route-label').textContent = route[0];
  byId('composer-hint').textContent = route[1];
  byId('composer-submit').textContent = route[2];
  input.placeholder = intent === 'new-task'
    ? 'Recommend books about…'
    : intent === 'side-question'
      ? 'What does this item mean in context?'
      : 'Too pop-sci · more case studies · the year is 2019…';
}

function updateSelectionClasses() {
  document.querySelectorAll('.item-card').forEach(card => {
    card.classList.toggle('selected', selected.has(card.dataset.itemId));
  });
  byId('selection-label').textContent = selected.size
    ? `${selected.size} item${selected.size === 1 ? '' : 's'} selected for feedback or a side question.`
    : 'Click an item or drag across items to annotate.';
  byId('clear-selection-button').hidden = selected.size === 0;
  renderComposerContext();
}

function selectOnly(itemId) {
  selected = new Set([itemId]);
  const artifact = activeArtifact();
  if (artifact) state.lastSelected[artifact.id] = itemId;
  updateSelectionClasses();
}

function addAnnotation(text, itemIds, classification) {
  const artifact = activeArtifact();
  if (!artifact) return false;
  const parsed = classification || classifyAnnotation(text);
  const annotation = {
    id: uid('annotation'),
    itemIds: [...new Set(itemIds)],
    text: text.trim(),
    types: parsed.types,
    verdict: parsed.verdict || null,
    status: 'pending',
    createdStep: artifact.step,
    createdAt: new Date().toISOString(),
    appliedStep: null
  };
  if ((annotation.verdict === 'negative' || annotation.types.includes('correction')) && !annotation.itemIds.length) {
    showNotice('Select at least one item for a rejection or correction.', 'warning');
    return false;
  }
  if (annotation.verdict === 'negative' && annotation.text.length < 3) {
    showNotice('A rejection needs a short reason.', 'warning');
    return false;
  }
  artifact.annotations.push(annotation);
  artifact.updatedAt = new Date().toISOString();
  state.convergence[artifact.id] = { emptyStreak: 0 };
  state.lastDiff = null;
  if (itemIds.length) state.lastSelected[artifact.id] = itemIds[itemIds.length - 1];
  saveState();
  render();
  toast('Annotation pending. Nothing changes until Sharpen.');
  return true;
}

async function generateArtifact(task) {
  setBusy(true, 'Bootstrapping artifact…');
  clearNotice();
  try {
    const data = await requestMistral(settings, [
      { role: 'system', content: settings.generationPrompt },
      { role: 'user', content: `Create a recommendation-list artifact for this task:\n\n${task}` }
    ]);
    const response = parseJsonContent(extractMessageContent(data));
    const artifact = bootstrapArtifact(task, response);
    commitArtifact(artifact);
    state.convergence[artifact.id] = { emptyStreak: 0 };
    state.lastDiff = null;
    selected = new Set();
    saveState();
    render();
    showNotice('Artifact created and stored locally. Review its open questions before the first Sharpen.', 'success');
  } catch (error) {
    showNotice(`${error.message} No artifact was committed. Check Settings and the Cloudflare API key, or load the local demo.`, 'error', '<button class="button quiet" type="button" data-action="load-demo">Load demo</button>');
  } finally {
    setBusy(false);
    render();
  }
}

async function sharpen() {
  const artifact = activeArtifact();
  if (!artifact || busy) return;
  clearNotice();
  const pending = artifact.annotations.filter(annotation => annotation.status === 'pending');
  if (!pending.length) {
    const before = JSON.stringify(artifact);
    const result = sharpenWithoutAnnotations(artifact);
    const after = JSON.stringify(result.artifact);
    const streak = convergenceFor(artifact.id).emptyStreak + 1;
    state.convergence[artifact.id] = { emptyStreak: streak };
    state.lastDiff = null;
    saveState();
    render();
    showNotice(`Nothing changed: no new annotations. Byte-identical: ${before === after}. Empty-closure streak: ${streak}/2.`, 'success');
    return;
  }
  const closure = computeClosure(artifact, pending);
  const context = createSharpenContext(artifact, pending, closure);
  if (!context.editableItems.length && !closure.additionAllowed) {
    const result = applyEmptyRefinement(artifact, pending, closure);
    commitArtifact(result.artifact);
    const emptyClosure = closure.itemIds.length === 0 && !closure.additionAllowed;
    state.convergence[artifact.id] = { emptyStreak: emptyClosure ? convergenceFor(artifact.id).emptyStreak + 1 : 0 };
    state.lastDiff = { artifactId: artifact.id, step: result.artifact.step };
    saveState();
    render();
    showNotice('Refinement completed without model edits. The complement and all item content stayed unchanged.', 'success');
    return;
  }
  setBusy(true, 'Computing entailment closure…');
  try {
    const data = await requestMistral(settings, [
      { role: 'system', content: settings.sharpenPrompt },
      { role: 'user', content: JSON.stringify(context) }
    ]);
    const response = parseJsonContent(extractMessageContent(data));
    const result = applySharpenResponse(artifact, pending, response, closure);
    commitArtifact(result.artifact);
    const emptyClosure = closure.itemIds.length === 0 && !closure.additionAllowed;
    state.convergence[artifact.id] = { emptyStreak: emptyClosure ? convergenceFor(artifact.id).emptyStreak + 1 : 0 };
    state.lastDiff = { artifactId: artifact.id, step: result.artifact.step };
    selected = new Set();
    saveState();
    render();
    const message = result.diff.length
      ? `Sharpen applied ${result.diff.length} scoped change${result.diff.length === 1 ? '' : 's'}; everything outside the closure stayed bit-identical.`
      : 'Sharpen produced no item changes. Read the “why nothing changed” note in the diff.';
    showNotice(result.warnings.length ? `${message} ${result.warnings.length} model proposal(s) were blocked.` : message, result.warnings.length ? 'warning' : 'success');
    byId('diff-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    showNotice(`Refinement failed: ${error.message} The last good item version is unchanged and pending annotations are preserved. Retry Sharpen.`, 'error');
  } finally {
    setBusy(false);
    render();
  }
}

async function askSideQuestion(itemId, question) {
  const artifact = activeArtifact();
  if (!artifact || busy) return;
  const target = artifact.items.find(item => item.id === itemId);
  if (!target) return;
  if (target.status === 'rejected') {
    showNotice('Rejected items are excluded from side-question context. Re-accept the item first.', 'warning');
    return;
  }
  setBusy(true, 'Asking with isolated context…');
  clearNotice();
  try {
    const context = createSideQuestionContext(artifact, itemId, question);
    const data = await requestMistral(settings, [
      { role: 'system', content: settings.sideQuestionPrompt },
      { role: 'user', content: JSON.stringify(context) }
    ]);
    const response = parseJsonContent(extractMessageContent(data));
    if (typeof response.answer !== 'string' || !response.answer.trim()) throw new Error('The side-question response has no answer.');
    const conflicts = Array.isArray(response.conflicts) ? response.conflicts.filter(conflict => conflict && typeof conflict.note === 'string') : [];
    const next = addSideQuestion(artifact, itemId, question, response.answer, conflicts);
    commitArtifact(next);
    saveState();
    render();
    showNotice(conflicts.length ? 'Side question answered. A conflict with your applied annotation was surfaced, not silently resolved.' : 'Side question attached as a collapsed card. The artifact items were not rewritten.', conflicts.length ? 'warning' : 'success');
  } catch (error) {
    showNotice(`Side question failed: ${error.message} No card or artifact change was committed.`, 'error');
  } finally {
    setBusy(false);
    render();
  }
}

function fillSettingsForm(candidate = settings) {
  byId('settings-model').value = candidate.model;
  byId('settings-route').value = candidate.apiRoute;
  byId('settings-temperature').value = candidate.temperature;
  byId('settings-max-tokens').value = candidate.maxTokens;
  byId('settings-timeout').value = candidate.timeoutMs;
  byId('settings-json').checked = candidate.jsonMode;
  byId('settings-generation-prompt').value = candidate.generationPrompt;
  byId('settings-sharpen-prompt').value = candidate.sharpenPrompt;
  byId('settings-side-prompt').value = candidate.sideQuestionPrompt;
}

function handleComposerSubmit(event) {
  event.preventDefault();
  if (busy) return;
  const input = byId('composer-input');
  const text = input.value.trim();
  if (!text) return;
  const intent = currentIntent();
  if (intent === 'new-task') {
    const task = text.replace(/^new task\s*:/i, '').trim();
    if (!task) {
      showNotice('Describe the new task before creating an artifact.', 'warning');
      return;
    }
    composerOverride = null;
    input.value = '';
    generateArtifact(task);
    return;
  }
  const artifact = activeArtifact();
  if (!artifact) return;
  if (intent === 'side-question' && !composerOverride?.mode) {
    const itemId = [...selected][0] || state.lastSelected[artifact.id] || artifact.items.find(item => item.status !== 'rejected')?.id;
    if (!itemId) {
      showNotice('Create or select an item before asking a side question.', 'warning');
      return;
    }
    composerOverride = null;
    input.value = '';
    askSideQuestion(itemId, text);
    return;
  }
  const itemIds = [...selected];
  let classification;
  if (composerOverride?.mode === 'reject') classification = { types: ['evaluation'], verdict: 'negative' };
  else if (composerOverride?.mode === 'correction') classification = { types: ['correction'], verdict: null };
  else classification = classifyAnnotation(text);
  const added = addAnnotation(text, itemIds, classification);
  if (added) {
    composerOverride = null;
    input.value = '';
  }
  renderComposerContext();
}

function handleDocumentClick(event) {
  const actionElement = event.target.closest('[data-action]');
  if (actionElement) {
    const action = actionElement.dataset.action;
    const artifact = activeArtifact();
    if (busy && !['dismiss-notice', 'toggle-artifact-index'].includes(action)) return;
    if (action === 'dismiss-notice') clearNotice();
    else if (action === 'new-task') {
      state.activeArtifactId = null;
      selected = new Set();
      composerOverride = null;
      saveState();
      render();
      byId('composer-input').focus();
    } else if (action === 'load-demo') {
      const demo = createDemoArtifact();
      commitArtifact(demo);
      state.convergence[demo.id] = { emptyStreak: 0 };
      state.lastDiff = null;
      selected = new Set();
      saveState();
      render();
      showNotice('Demo artifact stored locally. Annotate items, then use Sharpen with your configured Mistral backend.', 'success');
    } else if (action === 'toggle-artifact-index') {
      const index = byId('artifact-index');
      index.hidden = !index.hidden;
      document.querySelectorAll('[data-action="toggle-artifact-index"]').forEach(button => button.setAttribute('aria-expanded', String(!index.hidden)));
    } else if (action === 'switch-artifact') {
      state.activeArtifactId = actionElement.dataset.artifactId;
      selected = new Set();
      composerOverride = null;
      saveState();
      render();
    } else if (action === 'delete-artifact') {
      const id = actionElement.dataset.artifactId;
      const target = state.artifacts.find(candidate => candidate.id === id);
      if (target && window.confirm(`Delete “${target.title}” from this browser? This cannot be undone.`)) {
        state.artifacts = state.artifacts.filter(candidate => candidate.id !== id);
        delete state.convergence[id];
        delete state.lastSelected[id];
        if (state.activeArtifactId === id) state.activeArtifactId = null;
        if (state.lastDiff?.artifactId === id) state.lastDiff = null;
        selected = new Set();
        saveState();
        render();
      }
    } else if (action === 'export' && artifact) {
      const blob = new Blob([exportMarkdown(artifact)], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${artifact.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'sharpen-artifact'}.md`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      toast('Markdown export created.');
    } else if (action === 'open-settings') {
      fillSettingsForm();
      byId('settings-dialog').showModal();
    } else if (action === 'close-settings') byId('settings-dialog').close();
    else if (action === 'reset-settings') {
      fillSettingsForm(DEFAULT_SETTINGS);
      toast('Uncertain defaults loaded. Save locally to apply them.');
    } else if (action === 'wrong-shape' && artifact) byId('shape-dialog').showModal();
    else if (action === 'close-shape') byId('shape-dialog').close();
    else if (action === 'sharpen') sharpen();
    else if (action === 'dismiss-diff') {
      state.lastDiff = null;
      saveState();
      render();
    } else if (action === 'clear-selection') {
      selected = new Set();
      composerOverride = null;
      updateSelectionClasses();
    } else if (action === 'clear-composer') {
      byId('composer-input').value = '';
      composerOverride = null;
      renderComposerContext();
      byId('composer-input').focus();
    } else if (action === 'remove-annotation' && artifact) {
      artifact.annotations = artifact.annotations.filter(annotation => annotation.id !== actionElement.dataset.annotationId || annotation.status !== 'pending');
      saveState();
      render();
    } else if (action === 'quick-annotation' && artifact) {
      const itemId = actionElement.dataset.itemId;
      selectOnly(itemId);
      if (actionElement.dataset.preset === 'keep') addAnnotation('Keep this', [itemId], { types: ['evaluation'], verdict: 'positive' });
      else addAnnotation('More like this', [itemId], { types: ['direction', 'evaluation'], verdict: 'positive' });
    } else if (action === 'prepare-annotation' && artifact) {
      const itemId = actionElement.dataset.itemId;
      selectOnly(itemId);
      composerOverride = { intent: 'artifact-feedback', mode: actionElement.dataset.mode };
      byId('composer-input').value = '';
      renderComposerContext();
      byId('composer-input').focus();
    } else if (action === 'ask-about' && artifact) {
      const itemId = actionElement.dataset.itemId;
      selectOnly(itemId);
      composerOverride = { intent: 'side-question' };
      byId('composer-input').value = '';
      renderComposerContext();
      byId('composer-input').focus();
    } else if (action === 'focus-questions' && artifact) {
      const itemId = actionElement.dataset.itemId;
      const question = artifact.openQuestions.find(candidate => candidate.status === 'open' && (candidate.claimItemId === itemId || candidate.affectedItemIds.includes(itemId)));
      if (question) {
        const card = byId(`question-${question.id}`);
        card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        card?.classList.add('highlighted');
        setTimeout(() => card?.classList.remove('highlighted'), 1800);
      }
    } else if (action === 'unresolved-question' && artifact) {
      commitArtifact(markQuestionUnresolved(artifact, actionElement.dataset.questionId));
      saveState();
      render();
    } else if (action === 'approve-escalation' && artifact) {
      try {
        commitArtifact(approveEscalation(artifact, actionElement.dataset.questionId));
        state.convergence[artifact.id] = { emptyStreak: 0 };
        saveState();
        render();
        toast('Item unlocked. The original annotation is pending for the next Sharpen.');
      } catch (error) {
        showNotice(error.message, 'error');
      }
    } else if (action === 'fold-side-question' && artifact) {
      const sideQuestion = artifact.sideQuestions.find(question => question.id === actionElement.dataset.sideQuestionId);
      if (sideQuestion) addAnnotation(`Fold side answer into thesis: ${sideQuestion.answer}`, [sideQuestion.itemId], { types: ['correction'], verdict: null });
    } else if (action === 'resurface' && artifact) {
      const original = artifact.annotations.find(annotation => annotation.id === actionElement.dataset.annotationId);
      const verdict = actionElement.dataset.verdict;
      if (original) addAnnotation(`${verdict === 'positive' ? 'Re-confirmed' : 'Rejected'} after rewrite: ${original.text}`, [actionElement.dataset.itemId], { types: ['evaluation'], verdict });
    }
    return;
  }
  if (suppressClick) return;
  const item = event.target.closest('.item-card');
  if (item && !event.target.closest('button, input, textarea, select, summary, a, .side-question-card')) {
    const itemId = item.dataset.itemId;
    if (selected.has(itemId)) selected.delete(itemId);
    else selected.add(itemId);
    composerOverride = null;
    const artifact = activeArtifact();
    if (artifact && selected.size) state.lastSelected[artifact.id] = itemId;
    saveState();
    updateSelectionClasses();
  }
}

function handlePointerDown(event) {
  if (event.button !== 0 || event.target.closest('button, input, textarea, select, summary, a, .side-question-card')) return;
  const item = event.target.closest('.item-card');
  if (!item) return;
  dragState = { startX: event.clientX, startY: event.clientY, startId: item.dataset.itemId, moved: false };
}

function handlePointerOver(event) {
  const question = event.target.closest('[data-question-id].question-card');
  if (question && !dragState) {
    const artifact = activeArtifact();
    const data = artifact?.openQuestions.find(candidate => candidate.id === question.dataset.questionId);
    if (data) {
      document.querySelectorAll('.item-card').forEach(card => card.classList.toggle('question-highlight', data.affectedItemIds.includes(card.dataset.itemId)));
    }
  }
  if (!dragState) return;
  const item = event.target.closest('.item-card');
  if (!item) return;
  const distance = Math.hypot(event.clientX - dragState.startX, event.clientY - dragState.startY);
  if (distance < 6 && !dragState.moved) return;
  if (!dragState.moved) selected = new Set([dragState.startId]);
  dragState.moved = true;
  selected.add(item.dataset.itemId);
  updateSelectionClasses();
}

function handlePointerOut(event) {
  const question = event.target.closest('[data-question-id].question-card');
  if (question && !question.contains(event.relatedTarget)) {
    document.querySelectorAll('.item-card').forEach(card => card.classList.remove('question-highlight'));
  }
}

function handlePointerUp() {
  if (!dragState) return;
  if (dragState.moved) {
    suppressClick = true;
    const artifact = activeArtifact();
    if (artifact && selected.size) state.lastSelected[artifact.id] = [...selected][selected.size - 1];
    saveState();
    setTimeout(() => { suppressClick = false; }, 0);
  }
  dragState = null;
}

function handleKeyDown(event) {
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && event.target === byId('composer-input')) {
    byId('composer-form').requestSubmit();
    return;
  }
  if ((event.key === 'Enter' || event.key === ' ') && event.target.classList.contains('item-card')) {
    event.preventDefault();
    event.target.click();
  }
}

function handleDragStart(event) {
  const card = event.target.closest('[data-side-question-id].side-question-card');
  if (!card) return;
  sideQuestionDragId = card.dataset.sideQuestionId;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', sideQuestionDragId);
}

function handleDragOver(event) {
  if (sideQuestionDragId && event.target.closest('.item-card')) event.preventDefault();
}

function handleDrop(event) {
  const item = event.target.closest('.item-card');
  if (!sideQuestionDragId || !item) return;
  event.preventDefault();
  const artifact = activeArtifact();
  if (!artifact) return;
  try {
    commitArtifact(moveSideQuestion(artifact, sideQuestionDragId, item.dataset.itemId));
    saveState();
    render();
    toast('Side question moved. Routing corrected locally.');
  } catch (error) {
    showNotice(error.message, 'error');
  }
  sideQuestionDragId = null;
}

function init() {
  document.addEventListener('click', handleDocumentClick);
  document.addEventListener('pointerdown', handlePointerDown);
  document.addEventListener('pointerover', handlePointerOver);
  document.addEventListener('pointerout', handlePointerOut);
  document.addEventListener('pointerup', handlePointerUp);
  document.addEventListener('keydown', handleKeyDown);
  document.addEventListener('dragstart', handleDragStart);
  document.addEventListener('dragover', handleDragOver);
  document.addEventListener('drop', handleDrop);
  byId('composer-form').addEventListener('submit', handleComposerSubmit);
  byId('composer-input').addEventListener('input', () => {
    if (composerOverride?.mode && byId('composer-input').value) return;
    composerOverride = null;
    renderComposerContext();
  });
  byId('settings-form').addEventListener('submit', event => {
    event.preventDefault();
    settings = sanitizeSettings({
      model: byId('settings-model').value,
      apiRoute: byId('settings-route').value,
      temperature: Number(byId('settings-temperature').value),
      maxTokens: Number(byId('settings-max-tokens').value),
      timeoutMs: Number(byId('settings-timeout').value),
      jsonMode: byId('settings-json').checked,
      generationPrompt: byId('settings-generation-prompt').value,
      sharpenPrompt: byId('settings-sharpen-prompt').value,
      sideQuestionPrompt: byId('settings-side-prompt').value
    });
    saveSettings();
    byId('settings-dialog').close();
    render();
    toast('Settings saved in this browser. No API key was stored.');
  });
  byId('shape-form').addEventListener('submit', event => {
    event.preventDefault();
    const structure = byId('shape-structure').value;
    const note = byId('shape-note').value.trim();
    if (!note) return;
    addAnnotation(`${structure}: ${note}`, [...selected], { types: ['structure', 'direction'], verdict: null });
    byId('shape-note').value = '';
    byId('shape-dialog').close();
  });
  document.addEventListener('submit', event => {
    const form = event.target.closest('.question-answer-form');
    if (!form) return;
    event.preventDefault();
    const artifact = activeArtifact();
    if (!artifact) return;
    const answer = new FormData(form).get('answer');
    try {
      commitArtifact(answerOpenQuestion(artifact, form.dataset.questionId, answer));
      state.convergence[artifact.id] = { emptyStreak: 0 };
      state.lastDiff = { artifactId: artifact.id, step: artifact.step + 1 };
      saveState();
      render();
      toast('Answer saved immediately as a local diff.');
    } catch (error) {
      showNotice(error.message, 'error');
    }
  });
  render();
}

if (typeof document !== 'undefined') init();
