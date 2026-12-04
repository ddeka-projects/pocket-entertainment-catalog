"use strict";

const TASK_ACTIONS = {
  done: { label: "Mark Done", icon: '<path d="m5 12 4 4L19 6"/>' },
  ready: { label: "Move to Ready", icon: '<path d="M8 5 4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3"/>' },
  trash: { label: "Move to Trash", icon: '<path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/>' },
  restore: { label: "Restore task", icon: '<path d="M8 5 4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3"/>' },
};
const pendingTaskActions = new Set();

function setupTaskProfile() {
  document.body.classList.add("task-profile");
  document.title = "Task · Pocket Entertainment Catalog";
  document.querySelector(".app-header h1").textContent = "Tasks";
  elements.grid.setAttribute("aria-label", "Tasks");
  elements.statusFilters.setAttribute("aria-label", "Task status");
  elements.search.placeholder = "Search tasks";
  elements.sort.setAttribute("aria-label", "Sort tasks");
  const composer = document.querySelector("#task-composer");
  composer.hidden = false;
  composer.addEventListener("submit", submitNewTask);
  elements.grid.addEventListener("click", handleTaskAction);
  elements.sheetBody.addEventListener("click", handleTaskAction);
}

function renderTasks() {
  const searching = Boolean(state.search.trim());
  const message = { ready: "No tasks ready", done: "No tasks done", trash: "Trash is empty" };
  elements.empty.querySelector("h2").textContent = searching ? "No matching tasks" : message[state.statusFilter];
  elements.clearFilters.hidden = !searching;
  renderLocalRows(taskRowTemplate);
}

function taskRowTemplate({ record }) {
  const statusAction = record.status === "ready" ? "done" : "ready";
  return `<article class="task-row" data-task-status="${escapeAttribute(record.status)}">
    <button class="task-title" type="button" data-entry-id="${escapeAttribute(record.id)}">
      <span>${escapeHTML(record.title)}</span>
    </button>
    <div class="task-row-actions">${record.deleted_at
      ? taskActionButton(record, "restore", { compact: true })
      : taskActionButton(record, statusAction, { compact: true }) + taskActionButton(record, "trash", { compact: true })}
    </div>
  </article>`;
}

function taskActionButton(record, action, { compact = false } = {}) {
  const { label, icon } = TASK_ACTIONS[action];
  const className = compact ? "task-icon-button" : action === "trash" ? "danger-button" : "primary-button";
  const content = compact
    ? `<svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>`
    : label;
  return `<button class="${className}" type="button" data-task-id="${escapeAttribute(record.id)}" data-task-action="${action}"${compact ? ` title="${label}" aria-label="${label} · ${escapeAttribute(record.title)}"` : ""}>${content}</button>`;
}

function renderTaskDetail(entry) {
  const record = entry.record;
  state.detailEntry = entry;
  state.sheet.mode = "detail";
  state.sheet.entryId = record.id;
  state.sheet.dirty = false;
  const status = statusInfo(record.status).label;
  setSheetHeading(record.deleted_at ? `Trash · ${status}` : status, record.title);
  const statusAction = record.status === "ready" ? "done" : "ready";
  const actions = record.deleted_at
    ? taskActionButton(record, "restore")
    : `${taskActionButton(record, statusAction)}
       <button class="secondary-button" type="button" data-task-id="${escapeAttribute(record.id)}" data-task-action="edit">Edit</button>
       ${taskActionButton(record, "trash")}`;
  elements.sheetBody.innerHTML = `
    ${record.notes ? `<p class="detail-notes task-notes">${taskNotesHTML(record.notes)}</p>` : ""}
    <div class="detail-actions">${actions}</div>
    ${recordInformation(record)}`;
}

function taskNotesHTML(notes) {
  return notes.split(/(https?:\/\/[^\s<>"']+)/gi).map((part, index) => {
    if (index % 2 === 0) return escapeHTML(part);
    const url = part.replace(/[.,!?;:]+$/, "");
    return `<a href="${escapeAttribute(url)}" target="_blank" rel="noopener noreferrer">${escapeHTML(url)}</a>${escapeHTML(part.slice(url.length))}`;
  }).join("");
}

function openTaskEdit(entry) {
  const record = entry.record;
  state.sheet.mode = "edit";
  state.sheet.dirty = false;
  setSheetHeading(statusInfo(record.status).label, "Edit task");
  elements.sheetBody.innerHTML = `<form id="task-edit-form">
    <div class="form-grid">
      <label class="field full"><span>Title</span><input name="title" required maxlength="600" value="${escapeAttribute(record.title)}"></label>
      <label class="field full"><span>Notes</span><textarea name="notes" maxlength="20000">${escapeHTML(record.notes)}</textarea></label>
    </div>
    <div class="form-actions">
      <button class="primary-button" type="submit">Save changes</button>
      <button class="secondary-button" type="button" data-action="back-to-detail">Back</button>
    </div>
  </form>`;
  bindDirtyForm();
  focusFirstInSheet();
}

async function submitNewTask(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button[type="submit"]');
  if (!state.editor.owned || submit.disabled) return;
  const { title, notes } = form.elements;
  const payload = { title: title.value, notes: notes.value };
  const token = state.editor.token;
  title.focus({ preventScroll: true });
  await runMutation(form, async () => {
    await request("/api/tasks", { method: "POST", body: payload });
    if (state.editor.token !== token) return;
    if (title.value === payload.title) title.value = "";
    if (notes.value === payload.notes) notes.value = "";
    if (state.search) toast("Task added.", "success");
    state.statusFilter = "ready";
    refreshLocalFilters();
  });
}

async function submitTaskEdit(form) {
  const entry = entryById(state.sheet.entryId);
  if (!entry || !state.editor.owned) return;
  const id = entry.record.id;
  const token = state.editor.token;
  const data = new FormData(form);
  await runMutation(form, async () => {
    const saved = await request(`/api/tasks/${encodeURIComponent(id)}`, {
      method: "PATCH", body: { title: data.get("title"), notes: data.get("notes") }, etag: entry.etag,
    });
    if (state.editor.token !== token) return;
    if (state.sheet.mode === "edit" && state.sheet.entryId === id) renderTaskDetail(saved.entry);
    await loadLocalCatalog({ quiet: true, refreshDetail: false });
    toast("Task updated.", "success");
  });
}

function handleTaskAction(event) {
  const button = event.target.closest("[data-task-action]");
  if (!button || !state.editor.owned) return;
  const entry = entryById(button.dataset.taskId);
  if (!entry) return;
  const action = button.dataset.taskAction;
  if (action === "edit") return openTaskEdit(entry);
  return changeTaskStatus(entry, action, button);
}

async function changeTaskStatus(entry, action, button = null) {
  const id = entry.record.id;
  if (!state.editor.owned || pendingTaskActions.has(id)) return;
  const token = state.editor.token;
  const path = `/api/tasks/${encodeURIComponent(id)}`;
  const method = action === "trash" ? "DELETE" : action === "restore" ? "POST" : "PATCH";
  const body = action === "trash" ? undefined : action === "restore" ? {} : { status: action };
  pendingTaskActions.add(id);
  if (button) button.disabled = true;
  try {
    const { entry: saved } = await request(action === "restore" ? `${path}/restore` : path, {
      method, body, etag: entry.etag,
    });
    if (state.editor.token !== token) return;
    if (state.sheet.mode === "detail" && state.sheet.entryId === id) {
      if (action === "trash" || action === "restore") await closeLayer({ force: true });
      else renderTaskDetail(saved);
    }
    await loadLocalCatalog({ quiet: true, refreshDetail: false });
    if (state.editor.token !== token) return;
    if (action === "done") {
      toast("Marked done.", "success", 7000, {
        label: "Undo",
        run: () => changeTaskStatus(saved, "ready"),
      });
    } else {
      const messages = { ready: "Moved to Ready.", trash: "Moved to Trash.", restore: "Task restored." };
      toast(messages[action], "success");
    }
  } catch (error) {
    mutationError(error);
  } finally {
    pendingTaskActions.delete(id);
    if (button) button.disabled = false;
  }
}
