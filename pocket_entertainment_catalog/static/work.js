"use strict";

const LOCAL_PAGE_SIZE = 48;

function setupProfile() {
  document.querySelector(`[data-profile="${itemName}"]`).setAttribute("aria-current", "page");
  if (!isLocalProfile) return;
  elements.mediaFilters.hidden = true;
  elements.sort.querySelector('[value="journey"]').textContent = "Work Order";
  elements.sort.querySelector('[value="updated"]').textContent = "Last Updated";
  elements.sort.querySelector('[value="rating"]').remove();
  elements.syncLabel.textContent = "Local storage";
  elements.syncButton.dataset.state = "unavailable";
  elements.syncButton.title = "Projects and tasks are saved on the server.";
  elements.syncButton.setAttribute("aria-label", "Local storage status");
  document.querySelector("#work-pagination").setAttribute("aria-label", `${titleCase(itemName)} pages`);
  for (const [id, delta] of [["previous-page", -1], ["next-page", 1]]) {
    document.querySelector(`#${id}`).addEventListener("click", () => {
      state.page += delta;
      loadLocalCatalog({ quiet: true });
    });
  }
  if (isProject) setupProjectProfile();
  else setupTaskProfile();
}

function setupProjectProfile() {
  document.body.classList.add("project-profile");
  document.title = "Project · Pocket Entertainment Catalog";
  document.querySelector(".app-header h1").textContent = "Project Catalog";
  document.querySelector(".hero-copy .eyebrow").textContent = "Editing projects";
  document.querySelector(".orbit-label").textContent = "projects";
  document.querySelector(".empty-state h2").textContent = "No projects found";
  document.querySelector(".empty-state p").textContent = "Add a project to investigate, or adjust your filters.";
  document.querySelector("#add-entry span").textContent = "Add project";
  document.querySelector("#work-controls").hidden = false;
  for (const [id, field] of [["work-category", "categoryFilter"], ["work-source", "sourceOngoingFilter"]]) {
    document.querySelector(`#${id}`).addEventListener("change", (event) => {
      state[field] = event.target.value;
      refreshLocalFilters();
    });
  }
  document.querySelector("#manage-categories").addEventListener("click", openCategories);
}

async function loadLocalCatalog({ quiet = false, refreshDetail = true } = {}) {
  const generation = ++state.localRequest;
  state.refreshing = true;
  if (!quiet) renderLoading();
  const catalog = isTask ? "/api/tasks/catalog" : "/api/work/catalog";
  const projectFilters = isProject ? { category: state.categoryFilter, source_ongoing: state.sourceOngoingFilter } : {};
  const params = new URLSearchParams({
    status: state.statusFilter, ...projectFilters, search: state.search,
    sort: isTask && state.sort === "journey" ? "created" : state.sort,
    direction: state.sortDirections[state.sort], page: String(state.page), page_size: String(LOCAL_PAGE_SIZE),
  });
  try {
    const payload = await request(`${catalog}?${params}`);
    if (generation !== state.localRequest || !state.editor.owned) return;
    Object.assign(state, {
      entries: payload.entries,
      counts: payload.counts, total: payload.total, page: payload.page, pages: payload.pages,
      catalogRevision: payload.catalog_revision, loading: false,
    });
    if (isProject) {
      state.categories = payload.categories;
      state.statuses = payload.statuses;
    }
    renderFilters();
    render();
    elements.syncLabel.textContent = "Local storage";
    elements.syncButton.dataset.state = "unavailable";
    if (refreshDetail && state.sheet.mode === "detail" && state.sheet.entryId) {
      const id = encodeURIComponent(state.sheet.entryId);
      const fresh = await request(isTask ? `/api/tasks/${id}` : `/api/entries/${id}`);
      if (generation === state.localRequest && state.sheet.mode === "detail" && state.sheet.entryId === fresh.entry.record.id) {
        renderDetail(fresh.entry);
      }
    }
  } catch (error) {
    if (generation !== state.localRequest || !state.editor.owned) return;
    state.loading = false;
    elements.syncLabel.textContent = "Connection issue";
    elements.syncButton.dataset.state = "error";
    if (quiet) toast(error.message, "error");
    else renderLoadError(error);
  } finally {
    if (generation === state.localRequest) state.refreshing = false;
  }
}

function refreshLocalFilters() {
  state.page = 1;
  renderFilters();
  return loadLocalCatalog({ quiet: true });
}

let localSearchTimer;
function queueLocalSearch() {
  clearTimeout(localSearchTimer);
  // Invalidate a preceding response before the debounce expires.
  state.localRequest += 1;
  localSearchTimer = setTimeout(refreshLocalFilters, 220);
}

function categoryLabel(id) {
  return state.categories.find((c) => c.id === id)?.name || "Uncategorized";
}

function openWorkStorage() {
  openLayer("storage");
  setSheetHeading("Projects and tasks", "Local storage");
  elements.sheetBody.innerHTML = '<p class="form-note">Download a SQLite backup or export projects and tasks as JSON. Both include Trash.</p><p class="form-note">The app also keeps the latest seven daily snapshots, captured after the first change each day.</p><div class="detail-actions"><button class="primary-button" type="button" data-action="download-backup">Download backup</button><button class="secondary-button" type="button" data-action="export-json">Export JSON</button></div>';
}

function renderLocalStatusFilters(statuses) {
  elements.statusFilters.innerHTML = statuses.map((value) =>
    `<button class="filter-chip" type="button" data-status="${value}" aria-pressed="${state.statusFilter === value}">${statusInfo(value).label} · ${state.counts[value] || 0}</button>`
  ).join("");
}

function renderProjectFilters() {
  renderLocalStatusFilters(STATUS_ORDER);
  const category = document.querySelector("#work-category");
  category.innerHTML = '<option value="all">All categories</option>' + state.categories.map((c) =>
    `<option value="${escapeAttribute(c.id)}">${escapeHTML(c.name)}</option>`).join("");
  category.value = state.categoryFilter;
  document.querySelector("#work-source").value = state.sourceOngoingFilter;
}

function renderProjects() {
  elements.totalCount.textContent = String(state.counts.all || 0);
  elements.catalogSummary.textContent = [
    `${state.counts.ongoing || 0} ongoing`, `${state.counts.paused || 0} paused`,
    `${state.counts.planned || 0} planned next`, `${state.counts.investigate || 0} on your radar`,
  ].join(" · ");
  renderLocalRows(projectCardTemplate);
}

function renderLocalRows(template) {
  elements.grid.removeAttribute("aria-busy");
  elements.grid.innerHTML = state.entries.map(template).join("");
  elements.grid.hidden = state.entries.length === 0;
  elements.empty.hidden = state.entries.length !== 0;
  const start = (state.page - 1) * LOCAL_PAGE_SIZE + 1;
  const end = start + state.entries.length - 1;
  elements.resultCount.textContent = state.total > LOCAL_PAGE_SIZE
    ? `${start}–${end} of ${state.total} ${itemName}s`
    : pluralCount(state.total, itemName, `${itemName}s`);
  document.querySelector("#work-pagination").hidden = state.pages <= 1;
  document.querySelector("#previous-page").disabled = state.page <= 1;
  document.querySelector("#next-page").disabled = state.page >= state.pages;
  document.querySelector("#page-label").textContent = `Page ${state.page} of ${state.pages}`;
}

function projectCardTemplate({ record }) {
  const milestone = record.dates[STATUS_DATE_FIELDS[record.status].at(-1)];
  return `<button class="entry-card${record.deleted_at ? " deleted-card" : ""}" type="button" data-entry-id="${escapeAttribute(record.id)}" data-status="${record.status}">
    <span class="card-rail" aria-hidden="true"></span><span class="card-content">
      <span class="card-topline"><span class="media-label">${escapeHTML(categoryLabel(record.category_id))}</span><span class="status-label">${statusInfo(record.status).label}</span></span>
      <h2>${escapeHTML(record.work_title)}</h2>
      ${record.unit_title ? `<span class="unit-title">${escapeHTML(record.unit_title)}</span>` : ""}
      ${milestone ? `<span class="card-footer"><time datetime="${escapeAttribute(milestone)}">${escapeHTML(formatDate(milestone, { compact: true }))}</time></span>` : ""}
    </span></button>`;
}

function renderProjectDetail(entry) {
  state.detailEntry = entry;
  const record = entry.record;
  state.sheet.mode = "detail";
  state.sheet.entryId = record.id;
  state.sheet.dirty = false;
  setSheetHeading(record.unit_title || categoryLabel(record.category_id), record.work_title);
  const chips = [record.deleted_at ? "Deleted" : statusInfo(record.status).label,
    categoryLabel(record.category_id), record.source_ongoing ? "Source Ongoing" : null,
    record.release_year].filter(Boolean);
  const timeline = Object.entries(DATE_LABELS).map(([field, label]) =>
    `<div class="timeline-row${record.dates[field] ? " is-known" : ""}"><span class="timeline-dot" aria-hidden="true"></span><span>${label}</span><span class="timeline-date${record.dates[field] ? "" : " is-unknown"}">${record.dates[field] ? escapeHTML(formatDate(record.dates[field])) : "Unknown"}</span></div>`).join("");
  const transitions = NEXT_STATUS[record.status].map((target) =>
    `<button class="${target === "discontinued" ? "danger-button" : target === "paused" ? "secondary-button" : "primary-button"}" type="button" data-action="transition" data-target-status="${target}">${transitionLabel(record.status, target)}</button>`).join("");
  elements.sheetBody.innerHTML = `<div class="detail-meta">${chips.map((c) => `<span class="detail-chip">${escapeHTML(c)}</span>`).join("")}</div>
    <p class="detail-notes${record.notes ? "" : " is-empty"}">${escapeHTML(record.notes || "No notes yet.")}</p>
    <div class="timeline" aria-label="Lifecycle dates">${timeline}</div>
    ${record.legacy_history ? '<p class="form-note">Backfilled history may have unknown lifecycle dates.</p>' : ""}
    <div class="detail-actions">${record.deleted_at
      ? '<button class="primary-button" type="button" data-action="restore">Restore project</button>'
      : `${transitions}<button class="secondary-button" type="button" data-action="edit">Edit details</button><button class="text-button" type="button" data-action="correct-history">Correct History</button><button class="danger-button" type="button" data-action="delete">Delete</button>`}</div>
    ${recordInformation(record)}`;
}

async function openLegacyCreate() {
  if (state.sheet.dirty && !window.confirm("Discard the unsaved changes in this form?")) return;
  if (!await acquireEditor()) return;
  if (state.sheet.mode === null) openLayer("legacy");
  else {
    state.sheet.mode = "legacy";
    state.sheet.entryId = null;
    state.sheet.dirty = false;
  }
  setSheetHeading("Historical project", "Add legacy project");
  elements.sheetBody.innerHTML = projectFormTemplate(null, { legacy: true });
  bindDirtyForm();
  focusFirstInSheet();
}

function projectFormTemplate(record, { legacy = false } = {}) {
  const categories = state.categories.map((c) => `<option value="${escapeAttribute(c.id)}"${c.id === (record?.category_id || "uncategorized") ? " selected" : ""}>${escapeHTML(c.name)}</option>`).join("");
  const introduction = legacy
    ? '<p class="warning-panel">Choose the project’s existing status. Its lifecycle dates will be left blank.</p>'
    : '<p class="form-note">New projects begin in Investigate.</p><button class="text-button" type="button" data-action="add-legacy-project">Add legacy project</button>';
  return `${record ? "" : introduction}
    <form id="entry-form" data-legacy="${legacy}"><div class="form-grid">
      <label class="field full"><span>Work title <span class="required">*</span></span><input name="work_title" required maxlength="300" autocomplete="off" value="${escapeAttribute(record?.work_title || "")}"></label>
      <label class="field full"><span>Work unit</span><input name="unit_title" maxlength="200" placeholder="Season 1, Launch Trailer, a video name…" value="${escapeAttribute(record?.unit_title || "")}"><small>Optional scope within a title, creator, or account.</small></label>
      <label class="field"><span>Category</span><select name="category_id" required>${categories}</select></label>
      <label class="field"><span>Release year</span><input name="release_year" type="number" inputmode="numeric" min="1000" max="9999" placeholder="Optional" value="${record?.release_year ?? ""}"></label>
      ${legacy ? `<label class="field full"><span>Existing status</span><select name="status" required>${state.statuses.map((s) => `<option value="${s}"${s === "completed" ? " selected" : ""}>${statusInfo(s).label}</option>`).join("")}</select></label>` : ""}
      <label class="field full"><span>Source material</span><span class="source-toggle"><input name="source_ongoing" type="checkbox"${record?.source_ongoing ? " checked" : ""}><span>Source Ongoing</span></span><small>The source material is still being released. You can change this after finishing the project.</small></label>
      <label class="field full"><span>Notes</span><textarea name="notes" maxlength="20000">${escapeHTML(record?.notes || "")}</textarea></label>
    </div><div class="form-actions"><button class="primary-button" type="submit">${record ? "Save changes" : legacy ? "Add legacy project" : "Add project"}</button><button class="secondary-button" type="button" data-action="cancel-form">Cancel</button></div></form>`;
}

async function submitProjectEntry(form) {
  if (!state.editor.owned && !await acquireEditor()) return;
  const data = new FormData(form);
  const existing = state.sheet.entryId ? entryById(state.sheet.entryId) : null;
  const legacy = !existing && form.dataset.legacy === "true";
  const payload = Object.fromEntries(["work_title", "unit_title", "category_id", "release_year", "notes"].map((f) => [f, data.get(f) || null]));
  payload.source_ongoing = data.get("source_ongoing") === "on";
  if (legacy) payload.status = data.get("status");
  await runMutation(form, async () => {
    const response = await request(existing ? `/api/entries/${encodeURIComponent(existing.record.id)}` : legacy ? "/api/work/legacy" : "/api/entries", {
      method: existing ? "PATCH" : "POST", body: payload, editor: true, etag: existing?.etag,
    });
    await upsertEntry(response.entry);
    toast(existing ? "Project updated." : legacy ? "Legacy project added." : "Project added to Investigate.", "success");
    await closeLayer({ force: true });
  });
}

async function openCategories() {
  if (!await acquireEditor()) return;
  try {
    const payload = await request("/api/work/categories");
    state.categories = payload.categories;
    state.categoryEditing = null;
    openLayer("categories");
    renderCategories();
  } catch (error) {
    toast(error.message, "error");
  }
}

function renderCategories() {
  setSheetHeading("Project", "Categories");
  const editing = state.categories.find((c) => c.id === state.categoryEditing);
  state.sheet.dirty = false;
  elements.sheetBody.innerHTML = `<p class="form-note">Deleting a category moves its projects, including Trash, to Uncategorized.</p>
    <form id="category-form" data-category-id="${escapeAttribute(editing?.id || "")}"><label class="field"><span>${editing ? "Rename category" : "New category"}</span><input name="name" required maxlength="100" autocomplete="off" value="${escapeAttribute(editing?.name || "")}"></label><div class="form-actions"><button class="primary-button" type="submit">${editing ? "Save name" : "Create category"}</button>${editing ? '<button class="text-button" type="button" data-action="category-cancel">Cancel</button>' : ""}</div></form>
    <div class="category-list">${state.categories.map((c) => `<div class="category-row"><div><strong>${escapeHTML(c.name)}</strong><small>${pluralCount(c.work_count, "project", "projects")}${c.id === "uncategorized" ? " · Default" : ""}</small></div>${c.id !== "uncategorized" ? `<div class="category-actions"><button class="secondary-button" type="button" data-action="category-rename" data-category-id="${escapeAttribute(c.id)}" aria-label="Rename ${escapeAttribute(c.name)}">Rename</button><button class="danger-button" type="button" data-action="category-delete" data-category-id="${escapeAttribute(c.id)}" aria-label="Delete ${escapeAttribute(c.name)}">Delete</button></div>` : '<span class="detail-chip">Reserved</span>'}</div>`).join("")}</div>`;
  bindDirtyForm();
  focusFirstInSheet();
}

async function submitCategory(form) {
  if (state.categoryBusy) return;
  if (!state.editor.owned && !await acquireEditor()) return;
  const id = form.dataset.categoryId;
  const category = state.categories.find((c) => c.id === id);
  state.categoryBusy = true;
  try { await runMutation(form, async () => {
    await request(`/api/work/categories${id ? `/${encodeURIComponent(id)}` : ""}`, {
      method: id ? "PATCH" : "POST", body: { name: new FormData(form).get("name") }, editor: true, etag: category?.etag,
    });
    state.categoryEditing = null;
    await loadLocalCatalog({ quiet: true });
    renderCategories();
    toast(id ? "Category renamed." : "Category created.", "success");
  }); } finally { state.categoryBusy = false; }
}

async function handleCategoryAction(action, event) {
  if (state.categoryBusy) return;
  if (state.sheet.dirty && !window.confirm("Discard the unsaved category name?")) return;
  const id = event.target.closest("[data-category-id]")?.dataset.categoryId;
  if (action === "category-rename" || action === "category-cancel") {
    state.categoryEditing = action === "category-rename" ? id : null;
    renderCategories();
    return;
  }
  const category = state.categories.find((c) => c.id === id);
  if (!category || !window.confirm(`Delete “${category.name}”? Its projects will move to Uncategorized, including any in Trash.`)) return;
  if (!state.editor.owned && !await acquireEditor()) return;
  state.categoryBusy = true;
  try {
    const payload = await request(`/api/work/categories/${encodeURIComponent(id)}`, { method: "DELETE", editor: true, etag: category.etag });
    state.categories = payload.categories;
    if (state.categoryFilter === id) state.categoryFilter = "all";
    state.categoryEditing = null;
    await loadLocalCatalog({ quiet: true });
    renderCategories();
    toast("Category deleted. Its projects are now Uncategorized.", "success");
  } catch (error) {
    mutationError(error);
  } finally {
    state.categoryBusy = false;
  }
}

async function downloadWorkFile(kind) {
  const route = kind === "backup" ? "backup" : "export";
  try {
    const response = await fetch(`/api/work/${route}`, {
      headers: { "X-Page-Id": pageId, "X-Controller-Token": state.editor.token || "" },
      cache: "no-store", credentials: "same-origin",
    });
    if (!response.ok) {
      const payload = await response.json();
      const error = new APIError(payload.error?.message || "The download failed.", payload.error?.code, response.status);
      mutationError(error);
      return;
    }
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = route === "backup" ? "editing-backup.sqlite3" : "editing-export.json";
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    toast(error.message || "The download could not be completed.", "error");
  }
}
