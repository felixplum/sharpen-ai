import { normalizeText } from '../core/utils.js';
import { store } from '../store.js';
import { byId } from './dom.js';

function topLevelBlock(content, unit) {
  let block = unit;
  while (block?.parentElement && block.parentElement !== content) block = block.parentElement;
  return block?.parentElement === content ? block : null;
}

function orderedSelectionUnits(content, units) {
  const selected = new Set(units);
  const ordered = [...content.querySelectorAll('[data-selection-unit]')].filter(unit => selected.has(unit));
  return ordered.filter((unit, index) => !ordered.some((other, otherIndex) => otherIndex < index && other !== unit && other.contains(unit)));
}

export function selectionContextForUnits(content, units) {
  const ordered = orderedSelectionUnits(content, units);
  const blocks = [];
  for (const unit of ordered) {
    const block = topLevelBlock(content, unit);
    if (block && !blocks.includes(block)) blocks.push(block);
  }
  return {
    quote: ordered.map(unit => normalizeText(unit.textContent)).filter(Boolean).join('\n\n'),
    surroundingText: blocks.map(block => normalizeText(block.textContent)).filter(Boolean).join('\n\n'),
    anchor: ordered.at(-1) || null,
    units: ordered
  };
}

export function selectionRailUnits(content) {
  return [...content.querySelectorAll('[data-selection-unit]')].filter(unit => !unit.closest('.thread-attachment'));
}

export function renderSelectionRails(content) {
  if (!content) return;
  for (const unit of selectionRailUnits(content)) {
    const kind = unit.dataset.selectionUnit || 'text';
    const rail = document.createElement('button');
    rail.type = 'button';
    rail.className = 'selection-rail';
    rail.dataset.action = 'select-unit';
    rail.setAttribute('aria-label', `Select ${kind}`);
    rail.title = `Select ${kind}`;
    unit.prepend(rail);
  }
}

function clearSelectionHighlights() {
  document.querySelectorAll('.selection-active').forEach(element => element.classList.remove('selection-active'));
}

export function hideSelectionPopover() {
  store.pendingSelection = null;
  const popover = byId('selection-form');
  popover.hidden = true;
  byId('selection-input').value = '';
  byId('selection-quote').textContent = '';
  clearSelectionHighlights();
}

function positionSelectionPopover(rect) {
  const popover = byId('selection-form');
  const width = popover.offsetWidth;
  const height = popover.offsetHeight;
  const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
  let top = rect.bottom + 8;
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 8);
  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;
}

export function repositionSelectionPopover() {
  if (!store.pendingSelection?.anchor?.isConnected) return;
  const popover = byId('selection-form');
  if (popover.contains(document.activeElement)) return;
  positionSelectionPopover(store.pendingSelection.anchor.getBoundingClientRect());
}

export function openSelectionPopover(selection) {
  if (!selection.quote || !selection.anchor) return;
  store.pendingSelection = selection;
  clearSelectionHighlights();
  for (const unit of selection.units) unit.classList.add('selection-active');
  byId('selection-quote').textContent = selection.quote.length > 180 ? `${selection.quote.slice(0, 177)}…` : selection.quote;
  const popover = byId('selection-form');
  popover.hidden = false;
  positionSelectionPopover(selection.anchor.getBoundingClientRect());
  byId('selection-input').focus({ preventScroll: true });
}

export function handleSelectionOutsidePointerDown(event) {
  if (store.pendingSelection && !event.target.closest?.('#selection-form')) hideSelectionPopover();
}

export function handleContextMenu(event) {
  if (event.target.closest('.artifact-content')) hideSelectionPopover();
}
