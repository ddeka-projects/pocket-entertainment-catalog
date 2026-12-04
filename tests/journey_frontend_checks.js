(async () => {
  const entries = [
    ["Anime cut", "anime", "ongoing"],
    ["Game cut", "game", "paused"],
    ["Game credits", "game", "paused"],
    ["Animation cut", "animation", "ongoing"],
    ["Old anime cut", "anime", "completed", "2026-09-12T00:00:00.000Z"],
  ].map(([work_title, media_type, status, deleted_at], index) => ({
    record: { id: String(index), work_title, media_type, status, deleted_at, dates: {}, rating: null },
  }));
  mockRespond(pendingRequests[0], { token: "journey-token" });
  await flushMicrotasks();
  mockRespond(pendingRequests[1], {
    entries, media_types: ["anime", "animation", "game"], statuses: Object.keys(STATUS), catalog_revision: "1",
  });
  await flushMicrotasks();

  const click = (row, key, value) =>
    row.listeners.click[0]({ target: { closest: () => ({ dataset: { [key]: value } }) } });
  const media = (value) => click(elements.mediaFilters, "media", value);
  const status = (value) => click(elements.statusFilters, "status", value);
  const counts = (...expected) => expected.every((label) => elements.statusFilters.innerHTML.includes(label));
  check(counts("All · 4", "Trash · 1"), "All media starts with the complete count");
  media("anime");
  check(counts("All · 1", "Paused · 0", "Trash · 1"), "Media limits each status count");
  media("game");
  check(counts("All · 3", "Ongoing · 1", "Paused · 2"), "Selecting another medium adds its entries");
  status("ongoing");
  status("paused");
  check(elements.grid.innerHTML.includes("Game cut") && !elements.grid.innerHTML.includes("Anime cut"), "A status selection replaces the previous status");
  elements.search.value = "cut";
  elements.search.listeners.input[0]();
  check(counts("All · 2", "Ongoing · 1", "Paused · 1", "Trash · 1"), "Search filters all counts independently of the selected status");
  media("anime");
  check(counts("All · 1", "Trash · 0"), "Tapping a selected medium removes it from the filter");
  media("game");
  check(counts("All · 3", "Trash · 1") && elements.mediaFilters.innerHTML.includes('data-media="all" aria-pressed="true"'), "Removing the last selection returns to All media");
  media("anime");
  media("all");
  check(state.mediaFilter.size === 0 && counts("All · 3"), "All media clears the selections");

  if (typeof print === "function") print("Frontend checks passed");
  else console.log("Frontend checks passed");
})().catch(error => {
  if (typeof print === "function") { print(String(error)); quit(1); }
  else { console.error(error); process.exitCode = 1; }
});
