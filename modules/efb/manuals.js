import {
  MANUAL_STATUSES,
  onManualsSnapshot,
  createManual,
  updateManualMetadata,
  uploadRevision,
  archiveManual,
  unarchiveManual,
  deleteDraftManual,
  resolveViewableManual
} from '../../services/manualService.js';

const state = {
  view: null,
  companyId: null,
  userUid: null,
  canManage: false,
  manuals: [],
  search: '',
  unsubscribe: null,
  onEscape: null
};

function escapeHtml(value) {
  return `${value ?? ''}`
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function toDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value.toDate === 'function') return value.toDate();
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDate(value) {
  const date = toDate(value);
  return date ? date.toISOString().slice(0, 10) : '—';
}

function setStatus(message, tone = '') {
  const status = state.view?.querySelector('#efb-manual-status');
  if (!status) return;
  status.textContent = message || '';
  status.classList.toggle('is-error', tone === 'error');
  status.classList.toggle('is-success', tone === 'success');
}

function openModal(title, html) {
  const backdrop = state.view?.querySelector('#efb-modal-backdrop');
  const content = state.view?.querySelector('#efb-modal-content');
  if (!backdrop || !content) return;
  content.innerHTML = `<h3 id="efb-modal-title">${escapeHtml(title)}</h3>${html}`;
  backdrop.classList.remove('hidden');
  backdrop.setAttribute('aria-hidden', 'false');
  requestAnimationFrame(() => content.querySelector('input, select, button')?.focus());
}

function closeModal() {
  const backdrop = state.view?.querySelector('#efb-modal-backdrop');
  if (!backdrop) return;
  backdrop.classList.add('hidden');
  backdrop.setAttribute('aria-hidden', 'true');
  const content = state.view?.querySelector('#efb-modal-content');
  if (content) content.innerHTML = '';
}

function confirmAction(title, message, confirmLabel = 'Confirm', danger = false) {
  return new Promise((resolve) => {
    openModal(title, `
      <p>${escapeHtml(message)}</p>
      <div class="efb-modal-actions">
        <button type="button" class="vs-button vs-button--secondary vs-button--sm" id="efb-m-cancel">Cancel</button>
        <button type="button" class="vs-button ${danger ? 'vs-button--danger' : 'vs-button--primary'} vs-button--sm" id="efb-m-ok">${escapeHtml(confirmLabel)}</button>
      </div>`);
    state.view?.querySelector('#efb-m-cancel')?.addEventListener('click', () => {
      closeModal();
      resolve(false);
    });
    state.view?.querySelector('#efb-m-ok')?.addEventListener('click', () => {
      closeModal();
      resolve(true);
    });
  });
}

function formField(id, label, value = '', type = 'text', extra = '') {
  return `<label class="efb-ml-field">
    <span>${escapeHtml(label)}</span>
    <input type="${type}" id="${id}" value="${escapeHtml(value)}" ${extra} />
  </label>`;
}

function readValue(id) {
  const element = state.view?.querySelector(`#${id}`);
  return element ? `${element.value || ''}`.trim() : '';
}

function manualForm(manual = null, includeFile = true) {
  const issueNumber = manual?.issueNumber ?? '';
  const revisionNumber = manual?.revisionNumber ?? '';
  return `<div class="efb-ml-form">
    ${formField('efb-manual-name', 'Name of Manual', manual?.title || '', 'text', 'required')}
    ${formField('efb-manual-issue-number', 'Issue Number', issueNumber)}
    ${formField('efb-manual-issue-date', 'Issue Date', formatDate(manual?.issueDate), 'date')}
    ${formField('efb-manual-revision-number', 'Revision Number', revisionNumber, 'number', 'min="0" step="1"')}
    ${formField('efb-manual-revision-date', 'Revision Date', formatDate(manual?.revisionDate), 'date')}
    ${formField('efb-manual-next-revision-date', 'Next Revision Cycle Date', formatDate(manual?.nextRevisionDate || manual?.nextReviewDate), 'date')}
    ${includeFile ? `<label class="efb-ml-field efb-ml-field--wide">
      <span>Manual File (PDF)</span>
      <input type="file" id="efb-manual-file" accept=".pdf,application/pdf" required />
    </label>` : ''}
  </div>
  <div class="efb-modal-actions">
    <button type="button" class="vs-button vs-button--secondary vs-button--sm" id="efb-manual-cancel">Cancel</button>
    <button type="button" class="vs-button vs-button--primary vs-button--sm" id="efb-manual-save">Save Manual</button>
  </div>`;
}

function collectManualFields() {
  const revisionDate = readValue('efb-manual-revision-date');
  const issueDate = readValue('efb-manual-issue-date');
  return {
    title: readValue('efb-manual-name'),
    documentNumber: readValue('efb-manual-name'),
    category: 'Other',
    issueNumber: readValue('efb-manual-issue-number') || null,
    revisionNumber: readValue('efb-manual-revision-number') || null,
    issueDate: issueDate || null,
    revisionDate: revisionDate || null,
    effectiveDate: revisionDate || issueDate || new Date().toISOString().slice(0, 10),
    nextRevisionDate: readValue('efb-manual-next-revision-date') || null,
    nextReviewDate: readValue('efb-manual-next-revision-date') || null,
    distribution: { version: 1, type: 'company', roles: [], departments: [], aircraftTypes: [], aircraftRegistrations: [], userIds: [] }
  };
}

function visibleManuals() {
  if (state.canManage) return state.manuals.filter((manual) => manual.status !== MANUAL_STATUSES.ARCHIVED);
  return state.manuals.filter((manual) => manual.status === MANUAL_STATUSES.PUBLISHED);
}

function render() {
  const body = state.view?.querySelector('#efb-manuals-body');
  const hint = state.view?.querySelector('#efb-manuals-hint');
  if (!body) return;

  const needle = state.search.trim().toLowerCase();
  const manuals = visibleManuals()
    .filter((manual) => !needle || `${manual.title} ${manual.documentNumber || ''}`.toLowerCase().includes(needle))
    .sort((left, right) => `${left.title}`.localeCompare(`${right.title}`));

  if (!manuals.length) {
    body.innerHTML = `<tr><td colspan="7" class="efb-empty">No manuals available.</td></tr>`;
    if (hint) hint.textContent = state.search ? 'No manuals match your search.' : 'No manuals have been shared yet.';
    return;
  }

  body.innerHTML = manuals.map((manual) => {
    const actions = [`<button type="button" data-manual-action="view" data-manual-id="${escapeHtml(manual.id)}">View / Download</button>`];
    if (state.canManage) {
      actions.push(`<button type="button" data-manual-action="replace" data-manual-id="${escapeHtml(manual.id)}">Replace File</button>`);
      actions.push(`<button type="button" data-manual-action="edit" data-manual-id="${escapeHtml(manual.id)}">Edit Details</button>`);
      if (manual.status === MANUAL_STATUSES.PUBLISHED) {
        actions.push(`<button type="button" data-manual-action="archive" data-manual-id="${escapeHtml(manual.id)}">Archive</button>`);
      }
    }
    return `<tr>
      <td><strong>${escapeHtml(manual.title)}</strong></td>
      <td>${escapeHtml(manual.issueNumber ?? '—')}</td>
      <td>${escapeHtml(formatDate(manual.issueDate))}</td>
      <td>${escapeHtml(manual.revisionNumber ?? '—')}</td>
      <td>${escapeHtml(formatDate(manual.revisionDate))}</td>
      <td>${escapeHtml(formatDate(manual.nextRevisionDate || manual.nextReviewDate))}</td>
      <td><div class="efb-manual-actions">${actions.join('')}</div></td>
    </tr>`;
  }).join('');
  if (hint) hint.textContent = `${manuals.length} manual${manuals.length === 1 ? '' : 's'} available.`;
}

function openAddManual() {
  openModal('Add Manual', manualForm());
  state.view.querySelector('#efb-manual-cancel')?.addEventListener('click', closeModal);
  state.view.querySelector('#efb-manual-save')?.addEventListener('click', async () => {
    const fields = collectManualFields();
    const file = state.view.querySelector('#efb-manual-file')?.files?.[0];
    if (!fields.title) {
      setStatus('Manual name is required.', 'error');
      return;
    }
    if (!file) {
      setStatus('Choose a PDF file.', 'error');
      return;
    }
    try {
      await createManual(state.companyId, fields, { file, action: 'publish', actorUid: state.userUid });
      closeModal();
      setStatus(`"${fields.title}" shared successfully.`, 'success');
    } catch (error) {
      console.error('Add manual failed:', error);
      setStatus(error.message || 'Unable to add the manual.', 'error');
    }
  });
}

async function handleAction(action, manualId) {
  const manual = state.manuals.find((item) => item.id === manualId);
  if (!manual) return;

  if (action === 'view') {
    try {
      const resolved = await resolveViewableManual(state.companyId, manual);
      if (!resolved?.uri) throw new Error('This manual does not have an available file.');
      window.open(resolved.uri, '_blank', 'noopener,noreferrer');
    } catch (error) {
      setStatus(error.message || 'Unable to open the manual.', 'error');
    }
    return;
  }

  if (action === 'edit') {
    openModal('Edit Manual Details', manualForm(manual, false));
    state.view.querySelector('#efb-manual-cancel')?.addEventListener('click', closeModal);
    state.view.querySelector('#efb-manual-save')?.addEventListener('click', async () => {
      const fields = collectManualFields();
      if (!fields.title) {
        setStatus('Manual name is required.', 'error');
        return;
      }
      try {
        await updateManualMetadata(state.companyId, manual.id, fields);
        closeModal();
        setStatus(`"${fields.title}" details updated.`, 'success');
      } catch (error) {
        setStatus(error.message || 'Unable to update manual details.', 'error');
      }
    });
    return;
  }

  if (action === 'replace') {
    openModal('Replace Manual File', `<div class="efb-ml-form">
      ${formField('efb-replace-name', 'Name of Manual', manual.title, 'text', 'required')}
      ${formField('efb-replace-revision-number', 'New Revision Number', Number(manual.revisionNumber || 0) + 1, 'number', 'min="1" step="1"')}
      ${formField('efb-replace-revision-date', 'Revision Date', new Date().toISOString().slice(0, 10), 'date')}
      ${formField('efb-replace-next-revision-date', 'Next Revision Cycle Date', manual.nextRevisionDate || manual.nextReviewDate || '', 'date')}
      <label class="efb-ml-field efb-ml-field--wide"><span>Replacement PDF</span><input type="file" id="efb-replace-file" accept=".pdf,application/pdf" required /></label>
    </div>
    <div class="efb-modal-actions">
      <button type="button" class="vs-button vs-button--secondary vs-button--sm" id="efb-replace-cancel">Cancel</button>
      <button type="button" class="vs-button vs-button--primary vs-button--sm" id="efb-replace-save">Replace File</button>
    </div>`);
    state.view.querySelector('#efb-replace-cancel')?.addEventListener('click', closeModal);
    state.view.querySelector('#efb-replace-save')?.addEventListener('click', async () => {
      const file = state.view.querySelector('#efb-replace-file')?.files?.[0];
      const title = `${state.view.querySelector('#efb-replace-name')?.value || ''}`.trim();
      const revisionDate = `${state.view.querySelector('#efb-replace-revision-date')?.value || ''}`.trim();
      const nextRevisionDate = `${state.view.querySelector('#efb-replace-next-revision-date')?.value || ''}`.trim();
      if (!title || !file) {
        setStatus('Manual name and replacement PDF are required.', 'error');
        return;
      }
      try {
        await updateManualMetadata(state.companyId, manual.id, {
          title,
          documentNumber: title,
          issueNumber: manual.issueNumber,
          issueDate: manual.issueDate,
          revisionNumber: `${state.view.querySelector('#efb-replace-revision-number')?.value || ''}`.trim(),
          revisionDate,
          nextRevisionDate,
          nextReviewDate: nextRevisionDate,
          effectiveDate: revisionDate || new Date().toISOString().slice(0, 10),
          distribution: manual.distribution
        });
        await uploadRevision(state.companyId, manual.id, {
          revisionNumber: `${state.view.querySelector('#efb-replace-revision-number')?.value || ''}`.trim(),
          issueNumber: manual.issueNumber,
          issueDate: manual.issueDate,
          revisionDate,
          effectiveDate: revisionDate || new Date().toISOString().slice(0, 10),
          nextRevisionDate,
          nextReviewDate: nextRevisionDate,
          distribution: manual.distribution,
          reason: 'Manual file replaced',
          file
        }, { publish: true, actorUid: state.userUid });
        closeModal();
        setStatus(`"${title}" replacement published.`, 'success');
      } catch (error) {
        setStatus(error.message || 'Unable to replace the manual file.', 'error');
      }
    });
    return;
  }

  if (action === 'archive') {
    const confirmed = await confirmAction('Archive Manual', `Archive "${manual.title}"? It will remain in history but will no longer be shared.`, 'Archive', true);
    if (!confirmed) return;
    await archiveManual(state.companyId, manual.id);
    setStatus(`"${manual.title}" archived.`, 'success');
  }
}

export function initManuals(view, { companyId, userUid = null, canManage = false }) {
  state.view = view;
  state.companyId = companyId;
  state.userUid = userUid;
  state.canManage = canManage;

  view.querySelector('#efb-ml-add')?.addEventListener('click', openAddManual);
  view.querySelector('#efb-ml-search')?.addEventListener('input', (event) => {
    state.search = event.target.value;
    render();
  });
  view.querySelector('#efb-manuals-body')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-manual-action]');
    if (button) handleAction(button.dataset.manualAction, button.dataset.manualId).catch((error) => {
      console.error('Manual action failed:', error);
      setStatus(error.message || 'Manual action failed.', 'error');
    });
  });

  view.querySelector('#efb-modal-close')?.addEventListener('click', closeModal);
  view.querySelector('#efb-modal-backdrop')?.addEventListener('click', (event) => {
    if (event.target.id === 'efb-modal-backdrop') closeModal();
  });
  state.onEscape = (event) => {
    if (event.key === 'Escape') closeModal();
  };
  document.addEventListener('keydown', state.onEscape);

  state.unsubscribe = onManualsSnapshot(
    companyId,
    (manuals) => {
      state.manuals = manuals;
      view.querySelector('#efb-ml-add')?.toggleAttribute('disabled', !canManage);
      render();
    },
    (error) => {
      console.error('Manuals snapshot error:', error);
      setStatus('Unable to load manuals right now.', 'error');
    }
  );

  render();
  return {
    destroy() {
      state.unsubscribe?.();
      state.unsubscribe = null;
      if (state.onEscape) document.removeEventListener('keydown', state.onEscape);
      state.onEscape = null;
      state.view = null;
      state.companyId = null;
      state.userUid = null;
      state.canManage = false;
      state.manuals = [];
      state.search = '';
    }
  };
}
