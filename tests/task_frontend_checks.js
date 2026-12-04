(async () => {
  const empty = { entries: [], counts: {}, total: 0, page: 1, pages: 1, catalog_revision: "1" };
  const latest = () => pendingRequests.at(-1);
  const catalog = (entries, counts) => ({ ...empty, entries, counts, total: entries.length });
  check(latest().path === "/api/controller/claim", "Task claims control before loading");
  mockRespond(latest(), { token: "task-token" });
  await flushMicrotasks();
  check(latest().path.startsWith("/api/tasks/catalog?status=ready") && latest().path.includes("sort=created"), "Task opens to Ready in creation order");
  mockRespond(latest(), empty);
  await flushMicrotasks();

  const composer = document.querySelector("#task-composer");
  const submitButton = composer.querySelector('button[type="submit"]');
  composer.querySelectorAll = () => [submitButton];
  const notes = "Watch https://youtu.be/trailer?list=a&index=2. <b>Reference</b>";
  composer.elements = { title: { value: "Launch Trailer", focus() {} }, notes: { value: notes } };
  check(!composer.hidden && composer.listeners.submit.length === 1, "Task has an inline composer");
  const addEvent = { preventDefault() {}, currentTarget: composer };
  const added = composer.listeners.submit[0](addEvent);
  const addRequest = latest();
  const payload = JSON.parse(addRequest.options.body);
  check(addRequest.path === "/api/tasks" && addRequest.options.method === "POST", "Quick add uses the Task endpoint");
  check(payload.title === "Launch Trailer" && payload.notes === notes && Object.keys(payload).length === 2, "Quick add submits title and notes only");
  const beforeRepeat = pendingRequests.length;
  await composer.listeners.submit[0](addEvent);
  check(pendingRequests.length === beforeRepeat, "Repeating Enter during a save does not create a duplicate");
  const ready = { record: { id: "trailer-task", title: payload.title, notes, status: "ready", created_at: "2020-01-01T00:00:00.000Z", updated_at: "2020-01-01T00:00:00.000Z", deleted_at: null }, etag: "ready-etag" };
  mockRespond(addRequest, { entry: ready });
  await added;
  check(composer.elements.title.value === "" && composer.elements.notes.value === "", "Quick add clears the form after confirmation");
  mockRespond(latest(), catalog([ready], { ready: 1 }));
  await flushMicrotasks();
  check(elements.grid.innerHTML.includes('data-task-action="done"') && elements.grid.innerHTML.includes('data-task-action="trash"'), "A Ready row has direct actions");
  check(!elements.grid.innerHTML.includes("youtu.be"), "The compact list puts notes in the detail sheet");

  openDetail(ready.record.id);
  check(elements.sheetBody.innerHTML.includes('href="https://youtu.be/trailer?list=a&amp;index=2"'), "HTTP links in notes are clickable");
  check(elements.sheetBody.innerHTML.includes("&lt;b&gt;Reference&lt;/b&gt;"), "Note text is escaped");
  check(elements.sheetBody.innerHTML.includes("Record information") && !elements.sheetBody.innerHTML.includes("Lifecycle"), "Task details show technical record information");
  await closeLayer({ force: true });

  const checkmark = mockNode("task-complete-button");
  checkmark.dataset = { taskId: ready.record.id, taskAction: "done" };
  const completed = handleTaskAction({ target: { closest: () => checkmark } });
  const doneRequest = latest();
  check(doneRequest.options.headers["If-Match"] === ready.etag && JSON.parse(doneRequest.options.body).status === "done", "Mark Done sends a versioned status change");
  const done = { record: { ...ready.record, status: "done" }, etag: "done-etag" };
  mockRespond(doneRequest, { entry: done });
  await flushMicrotasks();
  mockRespond(latest(), catalog([], { done: 1 }));
  await completed;
  check(state.entries.length === 0, "Done tasks leave Ready");
  const undo = elements.toastRegion.children.at(-1).children[0];
  check(undo.textContent === "Undo", "Completion offers immediate Undo");
  undo.listeners.click[0]();
  const undoRequest = latest();
  check(undoRequest.options.headers["If-Match"] === done.etag && JSON.parse(undoRequest.options.body).status === "ready", "Undo reopens the version returned by Mark Done");
  const reopened = { record: ready.record, etag: "reopened-etag" };
  mockRespond(undoRequest, { entry: reopened });
  await flushMicrotasks();
  mockRespond(latest(), catalog([reopened], { ready: 1 }));
  await flushMicrotasks();
  check(state.entries[0].etag === reopened.etag, "Undo restores the row to Ready");
  check(taskRowTemplate(done).includes('data-task-action="ready"'), "Done rows can be reopened at any time");
  check(taskRowTemplate({ record: { ...done.record, deleted_at: "2020-01-01T00:00:00.000Z" } }).includes('data-task-action="restore"'), "Trash rows expose Restore");

  if (typeof print === "function") print("Frontend checks passed");
  else console.log("Frontend checks passed");
})().catch(error => {
  if (typeof print === "function") { print(String(error)); quit(1); }
  else { console.error(error); process.exitCode = 1; }
});
