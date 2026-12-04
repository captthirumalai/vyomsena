import { crewState } from './state.js';
import {
  query,
  escapeHtml,
  toProfileName,
  showToast,
  setStatus,
  formatExpiry,
  formatShortDate,
  toInputDate,
  toTimestampCandidate,
  generateId,
  openModal,
  closeModal,
  confirmModal,
  getStatusBadgeHtml,
  daysUntil,
  setFormField,
  isPilotRole
} from './utils.js';
import {
  getDocumentComplianceState,
  buildAttachmentEntry,
  normalizeDocumentAttachments,
  getDocumentStoragePaths,
  MAX_DOCUMENT_FILES
} from '../../services/documentService.js';
import { getReminderLogsForPilot } from '../../services/reminderSettingsService.js';
import { createPilotDocument, updatePilotDocumentWithAudit, removePilotDocument } from '../../services/crewService.js';
import { uploadUserDocumentFile, deleteUserDocumentFile } from '../../services/storageService.js';
import { validateDocumentFile, DOCUMENT_MAX_SIZE_BYTES } from '../../services/uploadLimits.js';
import { canPerformCrewAction } from '../../services/permissionService.js';
import {
  enqueueCrewDocumentCreate,
  enqueueCrewDocumentUpdate,
  enqueueCrewDocumentDelete,
  shouldQueueError
} from '../../services/crewDocumentSyncService.js';
import { DOCUMENT_MASTER_LIST, DOCUMENT_CATEGORIES } from './documentsConfig.js';
import { renderCrewScreen, renderDrawerView } from './directory.js';
import { renderQueueSyncState } from './queue.js';
import { selectPilot, refreshCrew } from './crew.js';

/* ================= DRAWER DOCUMENTS VIEW ================= */

function reminderLineFor(log) {
  if (!log) return '';
  const tier = `${log.tier || ''}` === 'expired' ? 'expired notice' : `${log.tier}-day tier`;
  const when = formatShortDate(log.sentAt);
  return `✉️ Reminded (${tier})${when && when !== 'N/A' ? ` · ${when}` : ''}`;
}

export async function renderPilotDocuments() {
  const container = query('#cm-drawer-view');
  if (!container) return;
  const pilotUid = crewState.selectedPilotUid;
  const docs = (crewState.docsByPilotCache.get(pilotUid) || [])
    .slice()
    .sort((a, b) => (daysUntil(a.expiryDate) ?? Number.MAX_SAFE_INTEGER) - (daysUntil(b.expiryDate) ?? Number.MAX_SAFE_INTEGER));

  let reminderByDoc = new Map();
  try {
    reminderByDoc = await getReminderLogsForPilot(crewState.activeOperatorUid, pilotUid);
  } catch (error) {
    console.warn('Reminder log load failed:', error);
  }

  const rows = docs
    .map((doc) => {
      const state = getDocumentComplianceState(doc);
      const expiry = formatExpiry(doc.expiryDate);
      const mark = state === 'Expired' ? '✕' : state === 'Expiring' ? '⚠' : '✓';
      const reminded = reminderLineFor(reminderByDoc.get(doc.firestoreId));
      return `
      <button type="button" class="cm-doc-row" data-doc-open="${escapeHtml(doc.firestoreId)}">
        <span class="cm-doc-row-status ${state === 'Expired' ? 'is-danger' : state === 'Expiring' ? 'is-warn' : 'is-valid'}">${mark}</span>
        <span class="cm-doc-row-main">
          <strong>${escapeHtml(doc.documentName || 'Untitled')}</strong>
          <span class="cm-doc-row-meta">${escapeHtml((doc.documentCategory || 'GENERAL').toUpperCase())}${doc.licenseOrCertificateNumber ? ` · ${escapeHtml(doc.licenseOrCertificateNumber)}` : ''}</span>
          ${reminded ? `<span class="cm-doc-row-reminded">${escapeHtml(reminded)}</span>` : ''}
        </span>
        <span class="cm-doc-row-status">${expiry.date !== 'N/A' ? `${escapeHtml(expiry.date)}${expiry.rel ? `<br />${escapeHtml(expiry.rel)}` : ''}` : 'No expiry'}</span>
        <span class="cm-doc-row-status">${getStatusBadgeHtml(state)}</span>
      </button>`;
    })
    .join('');

  const canEdit = canPerformCrewAction(crewState.activeCurrentUser, 'edit');
  container.innerHTML = `
    <div>
      <div class="cm-drawer-docs-head">
        <h4>Documents (${docs.length})</h4>
        ${canEdit ? `<button type="button" class="cm-btn cm-btn-primary cm-btn-sm" id="cm-doc-upload-toggle">+ Add Document</button>` : ''}
      </div>
      ${docs.length ? `<div class="cm-more-list">${rows}</div>` : '<div class="cm-drawer-view-empty">No documents uploaded yet.</div>'}
    </div>`;
  query('#cm-doc-upload-toggle')?.addEventListener('click', openDocumentUploadModal);
}

export function openDocumentUploadModal() {
  const pilotUid = crewState.selectedPilotUid;
  const pilot = crewState.pilotsCache.find((item) => item.uid === pilotUid) || crewState.activeCurrentUser;
  if (!pilotUid) {
    showToast('Select a pilot first.', 'warning');
    return;
  }
  openDocumentForm(pilot, null);
}

export function openDocumentForm(pilot, existingDoc = null) {
  const editing = Boolean(existingDoc);
  const categoryKey = `${existingDoc?.documentCategory || 'LICENCE'}`.toUpperCase();
  const docName = existingDoc?.documentName || '';
  const attachments = normalizeDocumentAttachments(existingDoc);
  const fileCount = attachments.length;
  const atFileLimit = fileCount >= MAX_DOCUMENT_FILES;
  const acceptTypes = 'application/pdf,image/jpeg,image/png,image/webp,.pdf';

  openModal(
    `
    <form id="cm-doc-upload-form" novalidate data-mode="${editing ? 'edit' : 'create'}" data-document-id="${escapeHtml(existingDoc?.firestoreId || '')}">
      <div class="cm-form-grid">
        <label class="cm-field">
          <span>Category</span>
          <select id="cm-doc-category-input" name="documentCategory">
            ${DOCUMENT_CATEGORIES.map((cat) => `<option value="${escapeHtml(cat.key)}">${escapeHtml(cat.label)}</option>`).join('')}
          </select>
        </label>
        <label class="cm-field">
          <span>Document name</span>
          <select id="cm-doc-name" name="documentName"><option value="">Select document...</option></select>
          <input type="text" id="cm-doc-name-custom" name="documentNameCustom" class="hidden" placeholder="Custom document name" />
        </label>
        <label class="cm-field"><span>License / Certificate number</span><input type="text" name="licenseNumber" value="${escapeHtml(existingDoc?.licenseOrCertificateNumber || '')}" placeholder="Optional" /></label>
        <label class="cm-field"><span>Issue date</span><input type="date" name="issueDate" value="${escapeHtml(toInputDate(existingDoc?.issueDate))}" /></label>
        <label class="cm-field"><span>Expiry date</span><input type="date" name="expiryDate" value="${escapeHtml(toInputDate(existingDoc?.expiryDate))}" /></label>
        <label class="cm-field"><span>Issuing authority</span><input type="text" name="authority" id="cm-doc-authority" value="${escapeHtml(existingDoc?.issuingAuthorityOrBody || '')}" placeholder="DGCA / Organization" /></label>
        <label class="cm-field"><span>Reminder lead (days)</span><input type="number" name="reminderDays" id="cm-doc-reminder" value="${escapeHtml(existingDoc?.reminderLeadTimeDays ?? 30)}" min="0" /></label>
        <label class="cm-field"><span>Notes / Remarks</span><textarea name="notesOrRemarks" rows="2" placeholder="Optional">${escapeHtml(existingDoc?.notesOrRemarks || '')}</textarea></label>
        ${editing
          ? atFileLimit
            ? `<p class="cm-field cm-field-full cm-field-note">All ${MAX_DOCUMENT_FILES} file slots are used. Remove a file from the document's detail view before adding a new one.</p>`
            : `<label class="cm-field cm-field-full"><span>New file (optional)</span><input type="file" name="documentFile" id="cm-doc-file" accept="${acceptTypes}" /><small class="cm-field-hint">Saved as the latest file (${fileCount} of ${MAX_DOCUMENT_FILES} used) · older files stay available</small></label>`
          : `<label class="cm-field cm-field-full"><span>File (PDF or image)</span><input type="file" name="documentFile" id="cm-doc-file" accept="${acceptTypes}" required /><small class="cm-field-hint">PDF, JPG, PNG or WebP · max 10 MB (images are auto-compressed)</small></label>`}
      </div>
      <p class="cm-form-status" id="cm-doc-upload-status"></p>
      <div class="cm-modal-actions">
        <button type="button" class="cm-btn cm-btn-ghost cm-btn-md" id="cm-doc-upload-cancel">Cancel</button>
        <button type="submit" class="cm-btn cm-btn-primary cm-btn-md" id="cm-doc-upload-submit">${editing ? 'Update Document' : 'Upload Document'}</button>
      </div>
    </form>
  `,
    { title: editing ? 'Update Document' : 'Add Document', subtitle: editing ? `Updating document for ${toProfileName(pilot)}.` : `Uploading for ${toProfileName(pilot)}.` }
  );

  const categoryInput = query('#cm-doc-category-input');
  if (categoryInput) {
    const matchesCategory = Array.from(categoryInput.options).some((option) => option.value === categoryKey);
    if (matchesCategory) categoryInput.value = categoryKey;
  }
  populateDocumentNames(categoryKey, docName);

  query('#cm-doc-category-input')?.addEventListener('change', (event) => onDocumentCategoryChange(event.target?.value || 'LICENCE'));
  query('#cm-doc-name')?.addEventListener('change', (event) => onDocumentNameChange(event.target?.value || ''));

  query('#cm-doc-file')?.addEventListener('change', (event) => {
    const file = event.target?.files?.[0];
    const status = query('#cm-doc-upload-status');
    if (!status) return;
    status.classList.remove('is-success');
    if (!file) {
      status.textContent = '';
      return;
    }
    const check = validateDocumentFile(file);
    if (!check.ok) {
      status.textContent = check.error;
      status.classList.add('is-error');
      event.target.value = '';
    } else {
      const mb = (file.size / (1024 * 1024)).toFixed(1);
      status.textContent = `${file.name} · ${mb} MB (max ${DOCUMENT_MAX_SIZE_BYTES / (1024 * 1024)} MB)`;
      status.classList.remove('is-error');
    }
  });

  query('#cm-doc-upload-cancel')?.addEventListener('click', closeModal);
  query('#cm-doc-upload-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (form.dataset.mode === 'edit') submitDocumentUpdate(form);
    else submitDocumentUpload(form);
  });
}

export async function openDocumentDetail(documentId) {
  const pilotUid = crewState.selectedPilotUid;
  const docs = crewState.docsByPilotCache.get(pilotUid) || [];
  const doc = docs.find((item) => item.firestoreId === documentId);
  if (!doc) return;
  crewState.activeDocument = doc;
  const state = getDocumentComplianceState(doc);
  const expiry = formatExpiry(doc.expiryDate);
  const canEdit = canPerformCrewAction(crewState.activeCurrentUser, 'edit');
  const canDelete = canPerformCrewAction(crewState.activeCurrentUser, 'delete');

  let lastReminded = 'Not sent yet';
  try {
    const reminderByDoc = await getReminderLogsForPilot(crewState.activeOperatorUid, pilotUid);
    const line = reminderLineFor(reminderByDoc.get(doc.firestoreId));
    if (line) lastReminded = line;
  } catch (error) {
    console.warn('Reminder log load failed:', error);
  }

  const attachments = normalizeDocumentAttachments(doc);
  const atFileLimit = attachments.length >= MAX_DOCUMENT_FILES;
  const fileRows = attachments
    .map((entry, index) => {
      const uploaded = formatShortDate(entry.uploadedAt);
      const label = index === 0 ? 'Latest' : 'Previous';
      const meta = [label, uploaded !== 'N/A' ? `uploaded ${uploaded}` : 'date unknown'].join(' · ');
      return `
      <div class="cm-doc-file-row" data-file-index="${index}">
        <span class="cm-doc-file-main">
          <strong>${escapeHtml(entry.fileName || 'File')}</strong>
          <span class="cm-doc-file-meta">${escapeHtml(meta)}</span>
        </span>
        <span class="cm-doc-file-actions">
          <button type="button" class="cm-btn cm-btn-ghost cm-btn-sm" data-file-preview="${index}">Preview</button>
          ${canDelete ? `<button type="button" class="cm-btn cm-btn-danger cm-btn-sm" data-file-remove="${index}">Remove</button>` : ''}
        </span>
      </div>`;
    })
    .join('');

  openModal(
    `
    <dl class="cm-drawer-kv">
      <div class="kv-row"><dt>Category</dt><dd>${escapeHtml((doc.documentCategory || 'GENERAL').toUpperCase())}</dd></div>
      <div class="kv-row"><dt>Status</dt><dd>${getStatusBadgeHtml(state)}</dd></div>
      <div class="kv-row"><dt>Number</dt><dd>${escapeHtml(doc.licenseOrCertificateNumber || 'N/A')}</dd></div>
      <div class="kv-row"><dt>Authority</dt><dd>${escapeHtml(doc.issuingAuthorityOrBody || 'N/A')}</dd></div>
      <div class="kv-row"><dt>Issue date</dt><dd>${escapeHtml(formatShortDate(doc.issueDate))}</dd></div>
      <div class="kv-row"><dt>Expiry</dt><dd>${escapeHtml(expiry.date)}${expiry.rel ? ` — ${escapeHtml(expiry.rel)}` : ''}</dd></div>
      <div class="kv-row"><dt>Reminder</dt><dd>${escapeHtml(`${doc.reminderLeadTimeDays ?? 'N/A'} day(s)`)}</dd></div>
      <div class="kv-row"><dt>Last reminded</dt><dd>${escapeHtml(lastReminded)}</dd></div>
      ${doc.notesOrRemarks ? `<div class="kv-row"><dt>Notes</dt><dd>${escapeHtml(doc.notesOrRemarks)}</dd></div>` : ''}
    </dl>
    <div class="cm-doc-files">
      <div class="cm-doc-files-head">
        <h5>Files (${attachments.length} of ${MAX_DOCUMENT_FILES})</h5>
        ${canEdit && !atFileLimit ? '<button type="button" class="cm-btn cm-btn-ghost cm-btn-sm" id="cm-doc-detail-addfile">+ Add file</button>' : ''}
      </div>
      ${attachments.length ? `<div class="cm-doc-file-list">${fileRows}</div>` : '<p class="cm-field-note">No file uploaded for this document yet.</p>'}
      ${atFileLimit ? `<p class="cm-field-note">All ${MAX_DOCUMENT_FILES} slots are used. Remove a file to upload a new one.</p>` : ''}
    </div>
    <div class="cm-modal-actions">
      ${canEdit ? `<button type="button" class="cm-btn cm-btn-ghost cm-btn-md" id="cm-doc-detail-edit">Edit</button>` : ''}
      ${canDelete ? `<button type="button" class="cm-btn cm-btn-danger cm-btn-md" id="cm-doc-detail-delete">Delete</button>` : ''}
    </div>
  `,
    { title: doc.documentName || 'Document' }
  );

  query('#cm-doc-detail-addfile')?.addEventListener('click', () => editDocumentWithForm(documentId));
  query('#cm-doc-detail-edit')?.addEventListener('click', () => editDocumentWithForm(documentId));
  query('#cm-doc-detail-delete')?.addEventListener('click', () => deleteDocument(documentId, doc));
  attachments.forEach((entry, index) => {
    query(`[data-file-preview="${index}"]`)?.addEventListener('click', () => previewDocument(doc, entry));
    query(`[data-file-remove="${index}"]`)?.addEventListener('click', () => removeDocumentFile(documentId, index));
  });
}

/* ================= DOCUMENT CATEGORY / NAME HELPERS ================= */

export function getDocumentCategoryKey() {
  return `${query('#cm-doc-category-input')?.value || 'LICENCE'}`.toUpperCase();
}

export function populateDocumentNames(categoryKey, selectedName = '') {
  const select = query('#cm-doc-name');
  const customInput = query('#cm-doc-name-custom');
  if (!select || !(select instanceof HTMLSelectElement)) return;
  const key = `${categoryKey || 'LICENCE'}`.toUpperCase();
  const isCustom = key === 'CUSTOM';
  const presets = DOCUMENT_MASTER_LIST[key] || [];
  const selected = `${selectedName || ''}`;

  select.innerHTML = isCustom
    ? ''
    : `<option value="">Select document...</option>${[
        ...(selected && !presets.some((item) => item.name === selected) ? [{ name: selected }] : []),
        ...presets
      ]
        .map((item) => `<option value="${escapeHtml(item.name)}">${escapeHtml(item.name)}</option>`)
        .join('')}`;

  if (customInput instanceof HTMLInputElement) {
    customInput.classList.toggle('hidden', !isCustom);
    if (isCustom) {
      customInput.value = selected;
      if (!selected) setFormField('#cm-doc-reminder', '30');
    } else {
      customInput.value = '';
    }
  }

  if (!isCustom && selected) {
    select.value = selected;
  }

  if (isCustom && !selected && customInput instanceof HTMLInputElement) {
    customInput.focus();
  }
}

export function onDocumentCategoryChange(categoryKey) {
  populateDocumentNames(categoryKey);
  const key = `${categoryKey || ''}`.toUpperCase();
  const presets = DOCUMENT_MASTER_LIST[key] || [];
  const first = key !== 'CUSTOM' ? presets[0] : null;

  query('#cm-doc-name')?.closest('.cm-field')?.classList.remove('is-invalid');
  query('#cm-doc-name-custom')?.closest('.cm-field')?.classList.remove('is-invalid');

  if (first) {
    setFormField('#cm-doc-authority', first.authority || '');
    setFormField('#cm-doc-reminder', `${first.reminderDays ?? 30}`);
  }

  const status = query('#cm-doc-upload-status');
  if (status) {
    status.textContent = '';
    status.classList.remove('is-success', 'is-error');
  }
}

export function onDocumentNameChange(name) {
  const presets = DOCUMENT_MASTER_LIST[getDocumentCategoryKey()] || [];
  const preset = presets.find((item) => item.name === name);
  if (!preset) return;
  setFormField('#cm-doc-authority', preset.authority || '');
  setFormField('#cm-doc-reminder', `${preset.reminderDays ?? 30}`);
}

/* ================= PREVIEW / DOWNLOAD ================= */

export function previewDocument(doc, entry = null) {
  const target = entry || normalizeDocumentAttachments(doc)[0] || null;
  const uri = target?.documentUri || doc?.documentUri || null;
  if (!uri) return;
  const fileName = target?.fileName || doc?.documentName || 'Document';
  openModal(
    `
    <p>${escapeHtml(doc.documentName || 'Document')} — ${escapeHtml(doc.documentCategory || 'GENERAL')}</p>
    <p class="cm-doc-file-meta">${escapeHtml(fileName)}</p>
    ${/\.pdf($|\?)/i.test(uri)
      ? `<iframe class="cm-pdf-viewer" src="${escapeHtml(uri)}" title="Document preview"></iframe>`
      : `<p>This file type can't be previewed inline. <a href="${escapeHtml(uri)}" target="_blank" rel="noopener noreferrer">Open in a new tab</a>.</p>`}
  `,
    { title: doc.documentName || 'Document' }
  );
}

export async function downloadDocument(doc, entry = null) {
  const target = entry || normalizeDocumentAttachments(doc)[0] || null;
  const uri = target?.documentUri || doc?.documentUri || null;
  if (!uri) return;
  window.open(uri, '_blank', 'noopener,noreferrer');
}

export function upsertDocInCache(pilotUid, document) {
  const current = crewState.docsByPilotCache.get(pilotUid) || [];
  const next = current.filter((item) => item.firestoreId !== document.firestoreId);
  next.push(document);
  crewState.docsByPilotCache.set(pilotUid, next);
}

export function getTargetPilot() {
  const pilotUid = crewState.selectedPilotUid || crewState.activeCurrentUser?.uid;
  return crewState.pilotsCache.find((pilot) => pilot.uid === pilotUid) || crewState.activeCurrentUser || null;
}

/* ================= UPLOAD / EDIT / DELETE ================= */

export async function submitDocumentUpload(form) {
  if (!(form instanceof HTMLFormElement)) return;
  const targetPilotUid = crewState.selectedPilotUid || crewState.activeCurrentUser?.uid;
  const status = query('#cm-doc-upload-status');
  if (!targetPilotUid) {
    if (status) status.textContent = 'Select a pilot before uploading a document.';
    return;
  }

  const documentCategory = form.documentCategory?.value?.trim() || 'GENERAL';
  const isCustomCategory = `${documentCategory}`.toUpperCase() === 'CUSTOM';
  const documentName = isCustomCategory ? form.documentNameCustom?.value?.trim() : form.documentName?.value?.trim();
  const licenseOrCertificateNumber = form.licenseNumber?.value?.trim() || null;
  const issueDate = toTimestampCandidate(form.issueDate?.value || null);
  const expiryDate = toTimestampCandidate(form.expiryDate?.value || null);
  const issuingAuthorityOrBody = form.authority?.value?.trim() || null;
  const notesOrRemarks = form.notesOrRemarks?.value?.trim() || null;
  const reminderLeadTimeDays = Number.parseInt(form.reminderDays?.value || '30', 10);
  const file = form.documentFile?.files?.[0] || null;
  const submit = query('#cm-doc-upload-submit');

  const requiredFields = [
    { input: isCustomCategory ? form.documentNameCustom : form.documentName, valid: Boolean(documentName) },
    { input: form.documentFile, valid: Boolean(file) }
  ];
  requiredFields.forEach(({ input }) => input?.closest('.cm-field')?.classList.remove('is-invalid'));

  const invalidFields = requiredFields.filter(({ valid }) => !valid);
  if (invalidFields.length) {
    invalidFields.forEach(({ input }) => input?.closest('.cm-field')?.classList.add('is-invalid'));
    if (status) {
      status.textContent = 'Document name and file are required.';
      status.classList.add('is-error');
    }
    return;
  }

  const targetPilot = getTargetPilot();
  const operatorId = isPilotRole() ? crewState.activeCurrentUser?.linkedOperator || null : crewState.activeOperatorUid;
  const readers = [targetPilotUid, operatorId].filter(Boolean);
  const firestoreId = generateId();
  const fileId = generateId();
  const editorUid = crewState.activeCurrentUser?.uid || null;
  let uploadResult = null;

  try {
    if (submit) {
      submit.disabled = true;
      const spinner = submit.querySelector('.cm-btn-spinner');
      if (spinner) spinner.classList.remove('hidden');
    }
    if (status) {
      status.textContent = 'Uploading file to Firebase Storage...';
      status.classList.remove('is-success', 'is-error');
    }

    uploadResult = await uploadUserDocumentFile({
      userId: targetPilotUid,
      documentId: firestoreId,
      file,
      fileId
    });
    const attachments = [buildAttachmentEntry(uploadResult, fileId, editorUid)];

    if (status) status.textContent = 'Saving metadata to Firestore...';

    await createPilotDocument({
      firestoreId,
      userId: targetPilotUid,
      userName: toProfileName(targetPilot),
      documentName,
      documentCategory,
      issueDate,
      expiryDate,
      issuingAuthorityOrBody,
      licenseOrCertificateNumber,
      notesOrRemarks,
      operatorId,
      readers,
      reminderLeadTimeDays: Number.isNaN(reminderLeadTimeDays) ? 30 : reminderLeadTimeDays,
      documentUri: uploadResult.documentUri,
      storagePath: uploadResult.storagePath,
      attachments,
      lastEditedBy: editorUid
    });

    form.reset();
    populateDocumentNames(getDocumentCategoryKey());
    if (status) {
      status.textContent = `Uploaded to ${uploadResult.storagePath}.`;
      status.classList.add('is-success');
    }
    showToast('Document uploaded.', 'success');

    await selectPilot(targetPilotUid);
    closeModal();
  } catch (error) {
    console.error('Document upload failed:', error);

    if (shouldQueueError(error)) {
      const queuedAttachments = uploadResult ? [buildAttachmentEntry(uploadResult, fileId, editorUid)] : [];
      const queuedDocumentUri = uploadResult?.documentUri || null;
      const queuedStoragePath = uploadResult?.storagePath || null;
      const queuedPayload = {
        firestoreId,
        userId: targetPilotUid,
        userName: toProfileName(targetPilot),
        documentName,
        documentCategory,
        issueDate,
        expiryDate,
        issuingAuthorityOrBody,
        licenseOrCertificateNumber,
        notesOrRemarks,
        operatorId,
        readers,
        reminderLeadTimeDays: Number.isNaN(reminderLeadTimeDays) ? 30 : reminderLeadTimeDays,
        documentUri: queuedDocumentUri,
        storagePath: queuedStoragePath,
        attachments: queuedAttachments,
        lastEditedBy: editorUid
      };

      enqueueCrewDocumentCreate({
        ...queuedPayload,
        isDirty: true
      });

      upsertDocInCache(targetPilotUid, {
        ...queuedPayload,
        lastModified: new Date(),
        isDirty: true
      });

      renderCrewScreen();
      renderDrawerView();
      renderQueueSyncState();
      if (status) {
        status.textContent = uploadResult
          ? 'Network unavailable. Metadata queued — the uploaded file is attached to the queued record.'
          : 'Network unavailable. Document upload queued and marked dirty.';
        status.classList.add('is-warning');
      }
      showToast('Network unavailable. Upload queued.', 'warning');
    } else {
      if (status) {
        status.textContent = error.message || 'Unable to upload document.';
        status.classList.add('is-error');
      }
      showToast(error.message || 'Unable to upload document.', 'error');
    }
  } finally {
    if (submit) {
      submit.disabled = false;
      const spinner = submit.querySelector('.cm-btn-spinner');
      if (spinner) spinner.classList.add('hidden');
    }
  }
}

export function editDocumentWithForm(documentId) {
  if (!canPerformCrewAction(crewState.activeCurrentUser, 'edit')) return;
  const pilotUid = crewState.selectedPilotUid || crewState.activeCurrentUser?.uid;
  const pilotDocs = crewState.docsByPilotCache.get(pilotUid) || [];
  const targetDoc = pilotDocs.find((item) => item.firestoreId === documentId);
  if (!targetDoc) return;
  const pilot = crewState.pilotsCache.find((item) => item.uid === pilotUid) || crewState.activeCurrentUser;
  openDocumentForm(pilot, targetDoc);
}

export async function submitDocumentUpdate(form) {
  if (!(form instanceof HTMLFormElement)) return;
  const documentId = form.dataset.documentId;
  const targetPilotUid = crewState.selectedPilotUid || crewState.activeCurrentUser?.uid;
  const status = query('#cm-doc-upload-status');
  const submit = query('#cm-doc-upload-submit');

  if (!documentId) {
    if (status) {
      status.textContent = 'Document reference is missing.';
      status.classList.add('is-error');
    }
    return;
  }

  const documentCategory = form.documentCategory?.value?.trim() || 'GENERAL';
  const isCustomCategory = `${documentCategory}`.toUpperCase() === 'CUSTOM';
  const documentName = isCustomCategory ? form.documentNameCustom?.value?.trim() : form.documentName?.value?.trim();

  const nameInput = isCustomCategory ? form.documentNameCustom : form.documentName;
  nameInput?.closest('.cm-field')?.classList.remove('is-invalid');
  if (!documentName) {
    nameInput?.closest('.cm-field')?.classList.add('is-invalid');
    if (status) {
      status.textContent = 'Document name is required.';
      status.classList.add('is-error');
    }
    return;
  }

  const reminderLeadTimeDays = Number.parseInt(form.reminderDays?.value || '30', 10);
  const updates = {
    documentName,
    documentCategory,
    licenseOrCertificateNumber: form.licenseNumber?.value?.trim() || null,
    issueDate: toTimestampCandidate(form.issueDate?.value || null) || null,
    expiryDate: toTimestampCandidate(form.expiryDate?.value || null) || null,
    issuingAuthorityOrBody: form.authority?.value?.trim() || null,
    notesOrRemarks: form.notesOrRemarks?.value?.trim() || null,
    reminderLeadTimeDays: Number.isNaN(reminderLeadTimeDays) ? 30 : reminderLeadTimeDays,
    isDirty: false
  };

  const file = form.documentFile?.files?.[0] || null;
  const currentDoc = (crewState.docsByPilotCache.get(targetPilotUid) || []).find(
    (item) => item.firestoreId === documentId
  );
  const currentAttachments = normalizeDocumentAttachments(currentDoc);
  const editorUid = crewState.activeCurrentUser?.uid || null;
  const fileId = file ? generateId() : null;
  let uploadedFile = null;

  if (file) {
    const fileField = form.documentFile;
    const check = validateDocumentFile(file);
    if (!check.ok) {
      fileField?.closest('.cm-field')?.classList.add('is-invalid');
      if (status) {
        status.textContent = check.error;
        status.classList.add('is-error');
      }
      return;
    }
    if (currentAttachments.length >= MAX_DOCUMENT_FILES) {
      if (status) {
        status.textContent = `A document can hold at most ${MAX_DOCUMENT_FILES} files. Remove one first.`;
        status.classList.add('is-error');
      }
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      if (status) {
        status.textContent = 'You are offline. A new file can only be uploaded with a connection — other changes will be queued.';
        status.classList.add('is-error');
      }
      return;
    }
    fileField?.closest('.cm-field')?.classList.remove('is-invalid');
  }

  try {
    if (submit) {
      submit.disabled = true;
      const spinner = submit.querySelector('.cm-btn-spinner');
      if (spinner) spinner.classList.remove('hidden');
    }

    if (file) {
      if (status) {
        status.textContent = 'Uploading file to Firebase Storage...';
        status.classList.remove('is-success', 'is-error', 'is-warning');
      }
      uploadedFile = await uploadUserDocumentFile({
        userId: targetPilotUid,
        documentId,
        file,
        fileId
      });
      const nextAttachments = [
        buildAttachmentEntry(uploadedFile, fileId, editorUid),
        ...currentAttachments
      ].slice(0, MAX_DOCUMENT_FILES);
      updates.attachments = nextAttachments;
      updates.documentUri = nextAttachments[0]?.documentUri || null;
      updates.storagePath = nextAttachments[0]?.storagePath || null;
    }

    if (status) {
      status.textContent = 'Saving document updates...';
      status.classList.remove('is-success', 'is-error', 'is-warning');
    }

    await updatePilotDocumentWithAudit(documentId, updates, editorUid);

    if (status) {
      status.textContent = file ? 'File uploaded and document updated with audit log.' : 'Document updated with audit log.';
      status.classList.add('is-success');
    }
    showToast(file ? 'New file saved as the latest version.' : 'Document updated.', 'success');

    if (targetPilotUid) await selectPilot(targetPilotUid);
    else await refreshCrew();
    closeModal();
  } catch (error) {
    console.error('Document edit failed:', error);
    if (shouldQueueError(error)) {
      enqueueCrewDocumentUpdate({
        documentId,
        updates,
        editedBy: editorUid
      });
      if (targetPilotUid) {
        const nextDocs = (crewState.docsByPilotCache.get(targetPilotUid) || []).map((item) =>
          item.firestoreId === documentId
            ? { ...item, ...updates, isDirty: true, lastEditedBy: editorUid, lastModified: new Date() }
            : item
        );
        crewState.docsByPilotCache.set(targetPilotUid, nextDocs);
        renderCrewScreen();
        renderDrawerView();
      }
      renderQueueSyncState();
      if (status) {
        status.textContent = uploadedFile
          ? 'Network unavailable. The new file was uploaded and the update is queued for sync.'
          : file
            ? 'Network unavailable. The file could not be uploaded — metadata changes were queued. Re-open the document and add the file again.'
            : 'Network unavailable. Update queued for sync.';
        status.classList.add('is-warning');
      }
      showToast('Network unavailable. Update queued.', 'warning');
    } else {
      if (uploadedFile?.storagePath) {
        try {
          await deleteUserDocumentFile(uploadedFile.storagePath);
        } catch (cleanupError) {
          console.warn('Rolled back file cleanup failed:', cleanupError);
        }
      }
      if (status) {
        status.textContent = error.message || 'Unable to update document.';
        status.classList.add('is-error');
      }
      showToast(error.message || 'Unable to update document.', 'error');
    }
  } finally {
    if (submit) {
      submit.disabled = false;
      const spinner = submit.querySelector('.cm-btn-spinner');
      if (spinner) spinner.classList.add('hidden');
    }
  }
}

export async function deleteDocument(documentId, documentRecord = null) {
  if (!canPerformCrewAction(crewState.activeCurrentUser, 'delete')) return;
  const status = query('#cm-doc-upload-status');
  const storagePaths = getDocumentStoragePaths(
    documentRecord || (crewState.docsByPilotCache.get(crewState.selectedPilotUid) || []).find((item) => item.firestoreId === documentId)
  );
  const fileCount = storagePaths.length;

  confirmModal({
    title: 'Delete document',
    message: `Delete this document${fileCount ? ` and its ${fileCount} storage file${fileCount > 1 ? 's' : ''}` : ''}? This cannot be undone.`,
    confirmLabel: 'Delete',
    danger: true,
    onConfirm: async () => {
      try {
        if (status) {
          status.textContent = 'Deleting document metadata...';
          status.classList.remove('is-success', 'is-error');
        }
        await removePilotDocument(documentId);
        for (const storagePath of storagePaths) {
          try {
            await deleteUserDocumentFile(storagePath);
          } catch (storageError) {
            console.warn('Storage file delete failed:', storageError);
          }
        }
        if (status) {
          status.textContent = 'Document deleted.';
          status.classList.add('is-success');
        }
        showToast('Document deleted.', 'success');
        if (crewState.selectedPilotUid) await selectPilot(crewState.selectedPilotUid);
        else await refreshCrew();
      } catch (error) {
        console.error('Document delete failed:', error);
        if (shouldQueueError(error)) {
          enqueueCrewDocumentDelete({
            documentId,
            storagePath: storagePaths[0] || null,
            storagePaths
          });
          const targetPilotUid = crewState.selectedPilotUid || crewState.activeCurrentUser?.uid;
          if (targetPilotUid) {
            const nextDocs = (crewState.docsByPilotCache.get(targetPilotUid) || []).filter((item) => item.firestoreId !== documentId);
            crewState.docsByPilotCache.set(targetPilotUid, nextDocs);
            renderCrewScreen();
            renderDrawerView();
          }
          renderQueueSyncState();
          if (status) {
            status.textContent = 'Network unavailable. Delete queued for sync.';
            status.classList.add('is-warning');
          }
          showToast('Network unavailable. Delete queued.', 'warning');
        } else {
          if (status) {
            status.textContent = error.message || 'Unable to delete document.';
            status.classList.add('is-error');
          }
          showToast(error.message || 'Unable to delete document.', 'error');
        }
      }
    }
  });
}

export async function removeDocumentFile(documentId, fileIndex) {
  if (!canPerformCrewAction(crewState.activeCurrentUser, 'delete')) return;
  const pilotUid = crewState.selectedPilotUid || crewState.activeCurrentUser?.uid;
  const doc = (crewState.docsByPilotCache.get(pilotUid) || []).find((item) => item.firestoreId === documentId);
  if (!doc) return;

  const attachments = normalizeDocumentAttachments(doc);
  const target = attachments[fileIndex];
  if (!target) return;

  confirmModal({
    title: 'Remove file',
    message: `Remove "${target.fileName || 'this file'}" from this document? The other files stay available.`,
    confirmLabel: 'Remove',
    danger: true,
    onConfirm: async () => {
      const remaining = attachments.filter((_, index) => index !== fileIndex);
      const latest = remaining[0] || null;
      const updates = {
        attachments: remaining,
        documentUri: latest?.documentUri || null,
        storagePath: latest?.storagePath || null,
        isDirty: false
      };
      const editorUid = crewState.activeCurrentUser?.uid || null;

      try {
        await updatePilotDocumentWithAudit(documentId, updates, editorUid);
        if (target.storagePath) {
          try {
            await deleteUserDocumentFile(target.storagePath);
          } catch (storageError) {
            console.warn('Storage file delete failed:', storageError);
          }
        }
        showToast('File removed.', 'success');
        if (pilotUid) await selectPilot(pilotUid);
        openDocumentDetail(documentId);
      } catch (error) {
        console.error('File remove failed:', error);
        if (shouldQueueError(error)) {
          enqueueCrewDocumentUpdate({
            documentId,
            updates,
            editedBy: editorUid,
            deleteStoragePaths: target.storagePath ? [target.storagePath] : null
          });
          if (pilotUid) {
            const nextDocs = (crewState.docsByPilotCache.get(pilotUid) || []).map((item) =>
              item.firestoreId === documentId
                ? { ...item, ...updates, isDirty: true, lastEditedBy: editorUid, lastModified: new Date() }
                : item
            );
            crewState.docsByPilotCache.set(pilotUid, nextDocs);
            renderCrewScreen();
            renderDrawerView();
          }
          renderQueueSyncState();
          showToast('Network unavailable. File removal queued.', 'warning');
          openDocumentDetail(documentId);
        } else {
          showToast(error.message || 'Unable to remove file.', 'error');
        }
      }
    }
  });
}
