(async () => {
  const initial = { entries: [], categories: [{ id: "uncategorized", name: "Uncategorized", work_count: 0 },
    { id: "anime", name: "Anime" }, { id: "games", name: "Games" }],
    statuses: Object.keys(STATUS), counts: {}, total: 0, page: 1, pages: 1, catalog_revision: "1" };
  check(pendingRequests[0].path === "/api/controller/claim", "Startup claims before reading data");
  mockRespond(pendingRequests[0], { token: "initial-token" });
  await flushMicrotasks();
  check(isProject && !pendingRequests[1].path.includes("kind="), "The Work bookmark opens projects only");
  check(!pendingRequests[1].path.includes("priority="), "Work browsing omits the removed priority filter");
  mockRespond(pendingRequests[1], initial);
  await flushMicrotasks();
  check(!state.loading && state.total === 0, "Empty profile loads");

  // A slow earlier search must never replace a newer filter response.
  state.search = "old";
  const older = loadLocalCatalog({ quiet: true });
  const oldRequest = pendingRequests[pendingRequests.length - 1];
  state.search = "new";
  const newer = loadLocalCatalog({ quiet: true });
  const newRequest = pendingRequests[pendingRequests.length - 1];
  check(newRequest.path.includes("search=new"), "Filters are sent to the server");
  mockRespond(newRequest, { ...initial, total: 7, catalog_revision: "3" });
  await newer;
  mockRespond(oldRequest, { ...initial, total: 99, catalog_revision: "2" });
  await older;
  check(state.total === 7 && state.catalogRevision === "3", "Stale search result ignored");

  async function selectFilter(id, key, value, expectedQuery) {
    const row = document.querySelector(id);
    const clicked = row.listeners.click[0]({ target: { closest: () => ({ dataset: { [key]: value } }) } });
    const request = pendingRequests.at(-1);
    check(request.path.includes(expectedQuery) && request.path.includes("page=1&"), "The selected filter is sent to the server at page one");
    mockRespond(request, initial);
    await clicked;
  }
  state.page = 7;
  await selectFilter("#work-category", "category", "anime", "category=anime&");
  await selectFilter("#work-category", "category", "games", "category=anime%2Cgames&");
  check(document.querySelector("#work-category").innerHTML.includes('data-category="games" aria-pressed="true"'), "Multiple category chips stay selected");
  await selectFilter("#work-category", "category", "anime", "category=games&");
  await selectFilter("#work-source", "source", "true", "source_ongoing=true");
  await selectFilter("#work-source", "source", "false", "source_ongoing=false");
  check(document.querySelector("#work-source").innerHTML.includes('data-source="true" aria-pressed="false"'), "Selecting a Source chip replaces the previous selection");
  const cleared = elements.clearFilters.listeners.click[0]();
  const clearRequest = pendingRequests[pendingRequests.length - 1];
  check(clearRequest.path.includes("category=all&source_ongoing=all"), "Clear filters resets Category and Source");
  mockRespond(clearRequest, initial);
  await cleared;

  // Keep the opened version while a form is active; use the latest list version
  // when the user opens that record again after closing the sheet.
  const opened = { record: { id: "work-a" }, etag: "opened" };
  const latest = { record: { id: "work-a" }, etag: "latest" };
  state.entries = [latest];
  state.detailEntry = opened;
  state.sheet.entryId = "work-a";
  check(entryById("work-a").etag === "opened", "Form keeps its original version");
  state.sheet.entryId = null;
  check(entryById("work-a").etag === "latest", "Reopening uses the current version");

  // Explicit release must finish before a fresh ownership claim. Closing an
  // editing sheet keeps whole-app ownership.
  state.editor.owned = true;
  const released = releaseControl();
  const releaseRequest = pendingRequests[pendingRequests.length - 1];
  const beforeClaim = pendingRequests.length;
  const acquired = acquireEditor();
  await flushMicrotasks();
  check(pendingRequests.length === beforeClaim, "New claim waits for release");
  mockRespond(releaseRequest, { ok: true });
  await released;
  await flushMicrotasks();
  const claimRequest = pendingRequests[pendingRequests.length - 1];
  check(claimRequest.path === "/api/controller/claim", "Claim follows completed release");
  mockRespond(claimRequest, { ok: true, token: "new-token" });
  check(await acquired, "Next editor is acquired");
  check(state.editor.owned && state.editor.token === "new-token", "Late release does not clear new ownership");
  state.sheet.dirty = false;
  await closeLayer({ force: true });
  check(state.editor.owned, "Closing a sheet retains app control");

  const routed = request("/api/entries", { method: "POST", body: {}, editor: true });
  const routedRequest = pendingRequests[pendingRequests.length - 1];
  check(routedRequest.path === "/api/work/entries", "Work writes use their own API");
  check(routedRequest.options.headers["X-Page-Id"] === pageId && routedRequest.options.headers["X-Controller-Token"] === "new-token", "Reads and writes carry controller grant");
  mockRespond(routedRequest, {});
  await routed;

  const beforeUncertain = pendingRequests.length;
  const uncertain = request("/api/entries", { method: "POST", body: {} }).catch(error => error);
  pendingRequests[pendingRequests.length - 1].reject(new Error("Connection reset"));
  const uncertainError = await uncertain;
  check(uncertainError.code === "save_uncertain" && uncertainError.message.includes("may already be saved"), "Connection loss does not imply the save failed");
  check(pendingRequests.length === beforeUncertain + 1, "Uncertain saves are never retried automatically");

  const form = projectFormTemplate(null);
  check(form.includes('<select name="category_id" required>'), "Category selection uses existing options");
  check(!form.includes('name="rating"') && !form.includes('name="priority"'), "Investigate has no rating or priority");
  check(form.includes('name="source_ongoing" type="checkbox">'), "New projects default Source Ongoing to unchecked");
  check(!form.includes("Add legacy project") && !form.includes('name="status"'), "The project form only offers standard creation");

  const sourceProject = { id: "source-project", work_title: "Still releasing", category_id: "uncategorized",
    status: "completed", source_ongoing: true, release_year: 2000,
    dates: { investigated_on: "2020-01-01", planned_on: "2020-01-02", started_on: "2020-01-03", ended_on: "2020-01-04" } };
  const projectCard = cardTemplate({ record: sourceProject });
  check(!projectCard.includes("Source Ongoing") && !projectCard.includes("2000"), "Compact project cards leave metadata to the detail sheet");
  check(projectCard.includes('datetime="2020-01-04"'), "Completed cards show the Ended milestone");
  check(cardTemplate({ record: { ...sourceProject, status: "paused" } }).includes('datetime="2020-01-03"'), "Paused cards use the Started milestone");
  for (const status of ["completed", "discontinued"]) {
    const terminalForm = projectFormTemplate({ ...sourceProject, status });
    check(terminalForm.includes('name="source_ongoing" type="checkbox" checked>'), "Terminal projects keep an editable source checkbox");
    renderProjectDetail({ record: { ...sourceProject, status }, etag: "source-version" });
    check(elements.sheetBody.innerHTML.includes("Source Ongoing") && elements.sheetBody.innerHTML.includes('data-action="edit"'), "Terminal details show Source Ongoing and allow editing");
  }
  check(!form.includes('name="kind"'), "Project forms create projects directly");

  // Checkbox omission means false; checked values must be sent as JSON booleans.
  const originalFormData = globalThis.FormData;
  globalThis.FormData = class {
    constructor(form) { this.values = form.values; }
    get(name) { return this.values[name] ?? null; }
  };
  for (const enabled of [false, true]) {
    state.sheet.mode = "edit";
    state.sheet.entryId = sourceProject.id;
    state.detailEntry = { record: sourceProject, etag: "source-version" };
    const editForm = mockNode("source-edit-form");
    editForm.values = { ...sourceProject, source_ongoing: enabled ? "on" : null };
    const submitted = submitProjectEntry(editForm);
    const saveRequest = pendingRequests[pendingRequests.length - 1];
    const payload = JSON.parse(saveRequest.options.body);
    check(saveRequest.options.method === "PATCH" && saveRequest.path === "/api/work/entries/source-project", "Source changes use the normal detail endpoint");
    check(payload.source_ongoing === enabled && !Object.hasOwn(payload, "status"), "Saving a source flag sends a boolean without changing lifecycle status");
    mockRespond(saveRequest, { entry: { record: { ...sourceProject, source_ongoing: enabled }, etag: "updated-version" } });
    await flushMicrotasks();
    const refresh = pendingRequests[pendingRequests.length - 1];
    check(refresh.path.startsWith("/api/work/catalog?"), "Source changes refresh the filtered results");
    mockRespond(refresh, initial);
    await submitted;
  }

  const dates = { investigated_on: "2020-01-01", planned_on: "2020-01-02", started_on: "2020-01-03", ended_on: "2020-01-04" };
  const completed = { record: { ...sourceProject, dates }, etag: "completed-version" };
  renderProjectDetail(completed);
  check(elements.sheetBody.innerHTML.includes('data-action="correct-history">Correct History'), "Work details offer Correct History");
  const historyForm = mockNode("work-history-form");
  historyForm.dataset.requireDates = "true";
  historyForm.elements = { status: { value: "completed" }, ...Object.fromEntries(Object.entries(dates).map(([field, value]) => [field, { value }])) };
  const savedQuery = elements.sheetBody.querySelector;
  elements.sheetBody.querySelector = (selector) => selector === "#history-form" ? historyForm : savedQuery.call(elements.sheetBody, selector);
  await openHistoryCorrection(completed.record.id);
  check(elements.sheetBody.innerHTML.includes('<select name="status">') && !elements.sheetBody.innerHTML.includes('name="rating"'), "Work history offers the status picker");
  historyForm.elements.status.value = "planned";
  elements.sheetBody.listeners.change[0]({ target: { matches: (selector) => selector === "#history-form [name=status]" } });
  check(historyForm.elements.investigated_on.value === dates.investigated_on && historyForm.elements.planned_on.required, "Rewinding keeps earlier milestones");
  check(historyForm.elements.started_on.disabled && historyForm.elements.started_on.value === "" && historyForm.elements.ended_on.value === "", "Rewinding clears later milestones");
  historyForm.values = Object.fromEntries(Object.entries(historyForm.elements).filter(([, input]) => !input.disabled).map(([field, { value }]) => [field, value]));
  const savedHistory = submitHistory(historyForm);
  const historyRequest = pendingRequests[pendingRequests.length - 1];
  const corrected = JSON.parse(historyRequest.options.body);
  check(historyRequest.path === "/api/work/entries/source-project/history" && historyRequest.options.headers["If-Match"] === completed.etag, "Work history uses the opened version and correct endpoint");
  check(corrected.status === "planned" && corrected.dates.started_on === null && corrected.dates.ended_on === null && !Object.hasOwn(corrected, "rating"), "History saves the selected status and cleared dates together");
  mockRespond(historyRequest, { entry: { record: { ...completed.record, ...corrected }, etag: "planned-version" } });
  await flushMicrotasks();
  mockRespond(pendingRequests[pendingRequests.length - 1], initial);
  await savedHistory;
  check(state.sheet.mode === "detail" && state.detailEntry.record.status === "planned", "History save shows the corrected record");
  elements.sheetBody.querySelector = savedQuery;
  globalThis.FormData = originalFormData;

  const denied = request("/api/work/catalog").catch(error => error);
  const deniedRequest = pendingRequests[pendingRequests.length - 1];
  mockRespond(deniedRequest, { ok: false, error: { code: "controller_transferred", message: "Taken elsewhere" } }, false);
  await denied;
  check(!state.editor.owned && !state.editor.token && !elements.controlGate.hidden && elements.application.inert, "A transferred grant blocks the full app");
  check(state.entries.length === 0, "Old page clears its visible records");

  if (typeof print === "function") print("Frontend checks passed");
  else console.log("Frontend checks passed");
})().catch(error => {
  if (typeof print === "function") { print(String(error)); quit(1); }
  else { console.error(error); process.exitCode = 1; }
});
