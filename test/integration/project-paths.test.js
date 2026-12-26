const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const fs = require("fs");
const os = require("os");
const path = require("path");

describe("recent-list project paths", () => {
  let list, fixtureRoot, fixtureParent;

  beforeEach(async () => {
    fixtureParent = fs.realpathSync.native(os.tmpdir());
    fixtureRoot = fs.realpathSync.native(
      fs.mkdtempSync(path.join(fixtureParent, "recent-list-paths-")),
    );
    const pack = await lumine.packages.activatePackage("recent-list");
    list = pack.mainModule.recentList;
  });

  afterEach(async () => {
    try {
      await lumine.packages.deactivatePackage("recent-list");
    } finally {
      removeFixture();
    }
  });

  function removeFixture() {
    const relative = path.relative(fixtureParent, fixtureRoot);
    if (
      !path.isAbsolute(fixtureRoot) ||
      !relative ||
      relative === ".." ||
      relative.startsWith(".." + path.sep) ||
      path.isAbsolute(relative) ||
      !path.basename(fixtureRoot).startsWith("recent-list-paths-")
    ) {
      throw new Error("The recent-list fixture escaped its temporary directory.");
    }
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }

  function loadProject(testContext, paths) {
    const getProjectsResult = [{ paths }];
    testContext.mock.method(lumine.history, "getProjects", () => getProjectsResult);
    return list.loadItems()[0];
  }

  it("keeps a filesystem root absolute when loading and opening a recent project", async (testContext) => {
    const root = path.parse(fixtureRoot).root;
    const item = loadProject(testContext, [root]);
    testContext.mock.method(lumine.project, "setState", async () => true);

    assert.deepEqual(item.paths, [root]);
    assert.deepEqual(list.prepareData(item), { pathsToOpen: [root], errs: [] });
    assert.equal(await list.performAction(item, "open-in-this-window"), true);
    assert.ok(
      lumine.project.setState.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [[root]]),
      ),
    );
  });

  it("normalizes dot segments and repeated roots without duplicating open paths", (testContext) => {
    const dotted = `${fixtureRoot}${path.sep}.${path.sep}child${path.sep}..${path.sep}`;
    const item = loadProject(testContext, [dotted, fixtureRoot, fixtureRoot + path.sep]);

    assert.deepEqual(item.paths, [fixtureRoot + path.sep]);
    assert.deepEqual(list.prepareData(item), { pathsToOpen: [fixtureRoot], errs: [] });
  });

  if (process.platform === "win32") {
    it("normalizes a lowercase drive letter from history", (testContext) => {
      if (!/^[A-Z]:/.test(fixtureRoot)) {
        return testContext.skip("The temporary directory does not use a drive letter.");
      }
      const lowercase = fixtureRoot[0].toLowerCase() + fixtureRoot.slice(1);
      const item = loadProject(testContext, [lowercase, fixtureRoot]);

      assert.deepEqual(item.paths, [fixtureRoot + path.sep]);
      assert.deepEqual(list.prepareData(item), { pathsToOpen: [fixtureRoot], errs: [] });
    });
  } else {
    it("preserves a literal trailing backslash in a recent directory name", (testContext) => {
      const literal = path.join(fixtureRoot, "literal") + "\\";
      fs.mkdirSync(literal);
      const item = loadProject(testContext, [literal]);

      assert.deepEqual(item.paths, [literal + path.sep]);
      assert.deepEqual(list.prepareData(item), { pathsToOpen: [literal], errs: [] });
    });
  }

  it("copies the exact history paths while normalizing the paths used to open", (testContext) => {
    const originalPaths = [fixtureRoot + path.sep, `${fixtureRoot}${path.sep}.${path.sep}`];
    const item = loadProject(testContext, originalPaths);

    assert.deepEqual(item.originalPaths, originalPaths);
    assert.notEqual(item.originalPaths, originalPaths);
    assert.equal(list.projectId(item), JSON.stringify(originalPaths));
    assert.deepEqual(item.paths, [fixtureRoot + path.sep]);
    originalPaths.push(path.join(fixtureRoot, "later"));
    assert.equal(item.originalPaths.length, 2);
  });

  it("removes a normalized entry from history using its original paths", async (testContext) => {
    const originalPaths = [fixtureRoot + path.sep, `${fixtureRoot}${path.sep}.${path.sep}`];
    const item = loadProject(testContext, originalPaths);
    testContext.mock.method(lumine.history, "removeProject", async () => {
      const mockResult = [];
      lumine.history.getProjects.mock.mockImplementation(() => mockResult);
    });
    list.ensureSelectList();
    await list.selectList.setItems([item]);

    await list.deleteSelected(item);

    assert.ok(
      lumine.history.removeProject.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [originalPaths]),
      ),
    );
    assert.deepEqual(list.items, []);
  });

  it("accepts a directory link without requiring a trailing separator", () => {
    const target = path.join(fixtureRoot, "target");
    const link = path.join(fixtureRoot, "link");
    fs.mkdirSync(target);
    fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");

    assert.deepEqual(list.prepareData({ paths: [link] }), { pathsToOpen: [link], errs: [] });
  });

  it("reports unavailable directories while retaining valid paths for other actions", (testContext) => {
    const missing = path.join(fixtureRoot, "missing");
    testContext.mock.method(lumine.notifications, "addError", () => {});

    assert.deepEqual(list.prepareData({ paths: [fixtureRoot, missing] }), {
      pathsToOpen: [fixtureRoot],
      errs: [missing],
    });
    assert.ok(lumine.notifications.addError.mock.callCount() > 0);
  });

  it("rejects an existing file as a project directory", (testContext) => {
    const file = path.join(fixtureRoot, "loose.txt");
    fs.writeFileSync(file, "Not a directory.\n");
    testContext.mock.method(lumine.notifications, "addError", () => {});

    assert.deepEqual(list.prepareData({ paths: [file] }), { pathsToOpen: [], errs: [file] });
    assert.ok(lumine.notifications.addError.mock.callCount() > 0);
  });

  it("reports a filesystem access failure instead of throwing from validation", (testContext) => {
    const originalStat = fs.statSync;
    testContext.mock.method(fs, "statSync", (target, ...args) => {
      if (target === fixtureRoot) throw new Error("Access denied");
      return originalStat(target, ...args);
    });
    testContext.mock.method(lumine.notifications, "addError", () => {});

    assert.deepEqual(list.prepareData({ paths: [fixtureRoot] }), {
      pathsToOpen: [],
      errs: [fixtureRoot],
    });
    assert.ok(lumine.notifications.addError.mock.callCount() > 0);
  });

  it("refuses to switch this window to only the surviving part of a project", (testContext) => {
    const missing = path.join(fixtureRoot, "missing");
    const item = loadProject(testContext, [fixtureRoot, missing]);
    testContext.mock.method(lumine.project, "setState", async () => true);
    testContext.mock.method(lumine.application, "openWindow", () => {});
    testContext.mock.method(lumine.notifications, "addError", () => {});

    assert.equal(list.performAction(item, "open-in-this-window"), false);
    assert.equal(lumine.project.setState.mock.callCount(), 0);
    assert.equal(lumine.application.openWindow.mock.callCount(), 0);
    assert.ok(lumine.notifications.addError.mock.callCount() > 0);
  });
});
