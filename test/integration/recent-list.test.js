const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { Icon } = require("lumine");

describe("recent-list", () => {
  let main, view, list;
  let iconRegistration;

  beforeEach(async () => {
    main = (await lumine.packages.activatePackage("recent-list")).mainModule;
    view = main.recentList;
  });

  afterEach(async () => {
    if (list) await list.destroy();
    list = null;
    iconRegistration?.dispose();
    iconRegistration = null;
    await lumine.packages.deactivatePackage("recent-list");
  });

  // The package computes its own match indices in filter(), so the row renderer
  // passes them to highlight explicitly rather than letting it use the built-in
  // matcher's. Render through a real list to prove that path end to end.
  function renderRow(item) {
    list = lumine.workspace.buildSelectList({
      items: [item],
      getItemId: (i) => JSON.stringify(i.paths),
      search: { getFilterText: (i) => i.paths[0] },
      renderItem: (i, options) => view.renderItem(i, options),
    });
    return list.getElement().querySelector("li");
  }

  describe("activation", () => {
    it("keeps the select-list DOM out of activation", () => {
      assert.equal(view.selectListHost, null);
      assert.equal(view.selectList, null);
    });

    it("defers the select list until its synchronous toggle command is used", async (t) => {
      const workspaceElement = lumine.views.getView(lumine.workspace);
      const host = { toggle: t.mock.fn() };
      const ensureSelectList = t.mock.method(view, "ensureSelectList", () => host);

      await lumine.commands.dispatch(workspaceElement, "recent-list:toggle");

      assert.ok(ensureSelectList.mock.callCount() > 0);
      assert.ok(host.toggle.mock.callCount() > 0);
      assert.equal(view.selectListHost, null);
    });
  });

  it("keeps a newer service edge when an older edge for the same provider is disposed", (t) => {
    const service = { openExternal: t.mock.fn(), showInFolder: t.mock.fn() };
    const first = main.consumeOpenExternal(service);
    const second = main.consumeOpenExternal(service);

    first.dispose();

    assert.equal(view.openExternalService, service);
    second.dispose();
    assert.equal(view.openExternalService, null);
  });

  describe("renderItem", () => {
    it("renders one line per project path", () => {
      const row = renderRow({
        paths: ["one" + path.sep, "two" + path.sep, "three" + path.sep],
        ibest: 0,
        matchIndices: [],
      });

      const lines = row.querySelectorAll(".primary-line");
      assert.equal(lines.length, 3);
      assert.equal(lines[0].textContent, "one" + path.sep);
      // Only the lines after the first carry the continuation class.
      assert.equal(lines[0].classList.contains("icon-line"), false);
      assert.equal(lines[1].classList.contains("icon-line"), true);
    });

    it("routes project paths through the shared icon registry", () => {
      const row = renderRow({
        paths: ["one" + path.sep],
        ibest: 0,
        matchIndices: [],
      });
      const line = row.querySelector(".primary-line");
      assert.equal(line.classList.contains("icon-file-directory"), true);

      iconRegistration = lumine.icons.addProvider(
        {
          id: "recent-list-spec",
          handles: ["path"],
          usesContext: true,
          iconFor(target) {
            return target.context === "recent-list" ? Icon.classes(["icon-flame"]) : null;
          },
        },
        { priority: 100 },
      );
      assert.equal(line.classList.contains("icon-flame"), true);
    });

    it("highlights only the best-matching line, using the package's own indices", () => {
      const row = renderRow({
        paths: ["one" + path.sep, "two" + path.sep],
        ibest: 1,
        matchIndices: [0, 1, 2],
      });

      const lines = row.querySelectorAll(".primary-line");
      assert.equal(lines[0].querySelectorAll(".character-match").length, 0);

      const matched = lines[1].querySelectorAll(".character-match");
      assert.equal(matched.length, 1);
      assert.equal(matched[0].textContent, "two");
    });

    it("renders plain text when there is nothing matched", () => {
      const row = renderRow({
        paths: ["one" + path.sep],
        ibest: 0,
        matchIndices: [],
      });

      assert.equal(row.querySelectorAll(".character-match").length, 0);
      assert.equal(row.querySelector(".primary-line").textContent, "one" + path.sep);
    });
  });

  describe("filter", () => {
    it("flattens the paths from a history snapshot only once across query changes", (t) => {
      const getProjectsResult = [{ paths: ["alpha", "beta"] }];
      const history = t.mock.method(lumine.history, "getProjects", () => getProjectsResult);
      const rows = view.loadItems();
      // Node's method tracker accepts objects but rejects arrays. Keep each
      // array's own instrumentation non-enumerable like the inherited method.
      const flatten = t.mock.fn(Array.prototype.flatMap);
      Object.defineProperty(rows, "flatMap", { value: flatten });
      const queryRows = rows.slice();
      const flattenQuery = t.mock.fn(Array.prototype.flatMap);
      Object.defineProperty(queryRows, "flatMap", { value: flattenQuery });

      assert.deepEqual(view.filter(queryRows, "al"), rows);
      assert.deepEqual(view.filter(queryRows, "beta"), rows);
      assert.equal(flatten.mock.callCount(), 1);
      assert.equal(flattenQuery.mock.callCount(), 0);

      const mockResult = [{ paths: ["gamma"] }];
      history.mock.mockImplementation(() => mockResult);
      const changed = view.loadItems();
      assert.deepEqual(view.filter(changed.slice(), "beta"), []);
      assert.deepEqual(view.filter(changed.slice(), "gamma"), changed);
    });

    it("calculates highlight graphemes only for the best path when a row is rendered", (t) => {
      const setCandidatesResult = {
        match: () => [
          { id: 0, score: 1, matchIndexes: [0] },
          { id: 1, score: 2, matchIndexes: [0] },
          { id: 2, score: 3, matchIndexes: [0] },
          { id: 3, score: 1, matchIndexes: [0] },
        ],
      };
      t.mock.method(lumine.tools.fuzzyMatcher, "setCandidates", () => setCandidatesResult);
      const segment = t.mock.method(Intl.Segmenter.prototype, "segment");
      const item = { paths: ["first", "second", "👩‍💻third"] };
      const offscreen = { paths: ["👩‍💻fourth"] };

      assert.deepEqual(view.filter([item, offscreen], "query"), [item, offscreen]);
      assert.equal(segment.mock.callCount(), 0);
      renderRow(item);
      assert.deepEqual(globalThis.callArgs(segment), [["👩‍💻third"]]);
      assert.equal(item.ibest, 2);
      assert.deepEqual(item.matchIndices, [0, 1, 2, 3, 4]);
    });

    it("reuses prepared paths and refreshes them after an in-place history change", (t) => {
      const item = { paths: ["alpha/", "beta/"] };
      const prepare = t.mock.method(lumine.tools.fuzzyMatcher, "setCandidates");
      assert.deepEqual(view.filter([item], "al"), [item]);
      const matcher = view.pathMatcherCache.matcher;
      assert.deepEqual(view.filter([item], "alpha"), [item]);
      assert.equal(prepare.mock.callCount(), 1);
      item.paths[0] = "gamma/";
      assert.deepEqual(view.filter([item], "alpha"), []);
      assert.deepEqual(view.filter([item], "gamma"), [item]);
      assert.equal(prepare.mock.callCount(), 1);
      assert.equal(view.pathMatcherCache.matcher, matcher);
    });

    const cases = [
      { title: "an emoji prefix", text: "😀alpha", query: "alpha", highlighted: "alpha" },
      { title: "a matched emoji", text: "test/😀alpha", query: "😀", highlighted: "😀" },
      { title: "a CJK prefix", text: "中alpha", query: "alpha", highlighted: "alpha" },
      { title: "a matched CJK character", text: "中alpha", query: "中", highlighted: "中" },
      { title: "a combining accent", text: "e\u0301clair", query: "clair", highlighted: "clair" },
      {
        title: "a matched decomposed accent",
        text: "cafe\u0301",
        query: "cafe",
        highlighted: "cafe\u0301",
      },
      {
        title: "a matched family emoji",
        text: "👨‍👩‍👧‍👦alpha",
        query: "👧",
        highlighted: "👨‍👩‍👧‍👦",
      },
      { title: "Latin accents", text: "café", query: "cafe", highlighted: "café" },
      { title: "Polish accents", text: "Łódź", query: "lodz", highlighted: "Łódź" },
      { title: "an expanding sharp s", text: "Straße", query: "strasse", highlighted: "Straße" },
      { title: "an expanding ligature", text: "Ægis", query: "aegis", highlighted: "Ægis" },
    ];

    for (const { title, text, query, highlighted } of cases) {
      it(`preserves the displayed path and highlight offsets with ${title}`, () => {
        const item = { paths: [text + path.sep] };
        const matches = view.filter([item], query);

        assert.deepEqual(matches, [item]);
        const row = renderRow(matches[0]);
        const line = row.querySelector(".primary-line");
        const spans = Array.from(line.querySelectorAll(".character-match"));
        assert.equal(line.textContent, text + path.sep);
        assert.equal(spans.map((span) => span.textContent).join(""), highlighted);
        assert.equal(new Set(item.matchIndices).size, item.matchIndices.length);
      });
    }

    it("highlights only the best path selected by the real matcher", () => {
      const item = { paths: ["other" + path.sep, "café" + path.sep] };

      assert.deepEqual(view.filter([item], "cafe"), [item]);
      const row = renderRow(item);
      const lines = row.querySelectorAll(".primary-line");
      assert.equal(item.ibest, 1);
      assert.equal(lines[0].querySelectorAll(".character-match").length, 0);
      assert.equal(lines[1].querySelector(".character-match").textContent, "café");
    });

    it("clears old highlights when the picker query is cleared", async (t) => {
      globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
      const getProjectsResult2 = [{ paths: ["😀alpha" + path.sep] }];
      t.mock.method(lumine.history, "getProjects", () => getProjectsResult2);
      view.ensureSelectList();
      await view.selectListHost.show();
      const model = view.selectList;
      const item = model.getSelectedItem();
      await model.setQuery("alpha");
      assert.equal(model.getElement().querySelector(".character-match").textContent, "alpha");

      await model.setQuery("");

      assert.equal(item.ibest, -1);
      assert.equal(item.matchIndices, null);
      assert.equal(model.getElement().querySelectorAll(".character-match").length, 0);
      assert.equal(model.getElement().querySelector(".primary-line").textContent, item.paths[0]);
    });

    it("prefers the more recent entry when path scores and depths tie", () => {
      const recent = { paths: [`one${path.sep}target${path.sep}`] };
      const older = { paths: [`two${path.sep}target${path.sep}`] };

      assert.deepEqual(view.filter([recent, older], "target"), [recent, older]);
      assert.ok(recent.score > older.score);
    });

    it("prefers a shallower path when matching scores tie, even if it is older", () => {
      const recent = { paths: [`a${path.sep}b${path.sep}target${path.sep}`] };
      const older = { paths: [`one${path.sep}target${path.sep}`] };

      assert.deepEqual(view.filter([recent, older], "target"), [older, recent]);
      assert.ok(older.score > recent.score);
    });
  });

  describe("service lifecycle", () => {
    it("keeps an old provided facade from opening UI in a new generation", async (t) => {
      const facade = main.provideRecentList();
      const previousView = view;
      await lumine.packages.deactivatePackage("recent-list");
      main = (await lumine.packages.activatePackage("recent-list")).mainModule;
      view = main.recentList;
      const host = { toggle: t.mock.fn() };
      const ensureSelectList = t.mock.method(view, "ensureSelectList", () => host);

      facade.toggle();

      assert.equal(ensureSelectList.mock.callCount(), 0);
      assert.equal(previousView.selectListHost, null);
      assert.equal(view.selectListHost, null);
      main.provideRecentList().toggle();
      assert.ok(ensureSelectList.mock.callCount() > 0);
      assert.ok(host.toggle.mock.callCount() > 0);
    });

    it("disposes only the external provider edge that is still current", () => {
      const first = {};
      const second = {};
      const firstEdge = main.consumeOpenExternal(first);
      const secondEdge = main.consumeOpenExternal(second);

      firstEdge.dispose();

      assert.equal(view.openExternalService, second);
      secondEdge.dispose();
      assert.equal(view.openExternalService, null);
    });

    it("keeps late edge disposal from clearing the same provider in a new generation", async () => {
      const provider = {};
      const previousView = view;
      const previousEdge = main.consumeOpenExternal(provider);
      await lumine.packages.deactivatePackage("recent-list");
      main = (await lumine.packages.activatePackage("recent-list")).mainModule;
      view = main.recentList;
      const currentEdge = main.consumeOpenExternal(provider);

      previousEdge.dispose();

      assert.equal(previousView.openExternalService, null);
      assert.equal(view.openExternalService, provider);
      assert.equal(view.selectListHost, null);
      currentEdge.dispose();
      assert.equal(view.openExternalService, null);
    });
  });
});
