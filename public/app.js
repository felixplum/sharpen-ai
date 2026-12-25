import { handleDocumentClick } from './events/actions.js';
import { handleComposerSubmit, handleKeyDown, handleSelectionSubmit, handleSettingsSubmit, handleThreadSubmit } from './events/forms.js';
import { store } from './store.js';
import { byId, resizeComposer, toast } from './ui/dom.js';
import { handleHistoryClose } from './ui/history.js';
import { render } from './ui/render.js';
import { handleContextMenu, handleSelectionOutsidePointerDown, repositionSelectionPopover } from './ui/selection.js';

function init() {
  store.notify = toast;
  document.addEventListener('click', handleDocumentClick);
  document.addEventListener('pointerdown', handleSelectionOutsidePointerDown, true);
  document.addEventListener('contextmenu', handleContextMenu);
  document.addEventListener('keydown', handleKeyDown);
  document.addEventListener('submit', handleThreadSubmit);
  window.addEventListener('scroll', repositionSelectionPopover, { passive: true });
  window.addEventListener('resize', repositionSelectionPopover);
  byId('composer-form').addEventListener('submit', handleComposerSubmit);
  byId('composer-input').addEventListener('input', event => resizeComposer(event.target));
  byId('selection-form').addEventListener('submit', handleSelectionSubmit);
  byId('settings-form').addEventListener('submit', handleSettingsSubmit);
  byId('history-dialog').addEventListener('close', handleHistoryClose);
  render();
}

if (typeof document !== 'undefined') init();
