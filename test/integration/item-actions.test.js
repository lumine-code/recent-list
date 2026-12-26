const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const path = require("path");

describe("recent-list item actions", () => {
  let main, list;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    // No activation commands here, so a plain activation resolves; it also
    // loads the package keymap the actions list reads.
    main = (await lumine.packages.activatePackage("recent-list")).mainModule;
    list = main.recentList;
    list.ensureSelectList();
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("recent-list");
  });

  it("describes its declared actions through the command registry and keymap", async (t) => {
    // Older editors only expose getProjects.
    lumine.history.hasProjects = undefined;
    t.after(() => delete lumine.history.hasProjects);
    list.selectListHost.getPanel();
    const item = {
      paths: [__dirname + path.sep],
      texts: [__dirname],
      originalPaths: [__dirname],
    };
    await list.selectList.setItems([item]);
    const getProjectsResult = [{ paths: [__dirname] }];
    const getProjects = t.mock.method(lumine.history, "getProjects", () => getProjectsResult);
    const actions = list.selectList.getAvailableActions();
    const byCommand = new Map(actions.map((action) => [action.command, action]));

    const here = byCommand.get("recent-list:open-in-this-window");
    assert.equal(here.name, "Open In This Window");
    assert.equal(
      here.description,
      "Open the project here, restoring the editors it was last left with.",
    );
    assert.deepEqual(here.keystrokes, [process.platform === "darwin" ? "cmd-enter" : "ctrl-enter"]);

    assert.deepEqual(byCommand.get("recent-list:add-to-project").keystrokes, ["shift-enter"]);
    assert.deepEqual(byCommand.get("recent-list:open").keystrokes, ["alt-enter"]);
    assert.deepEqual(byCommand.get("recent-list:remove-from-history").keystrokes, ["alt-delete"]);
    assert.deepEqual(byCommand.get("recent-list:open-in-new-window").keystrokes, ["enter"]);

    const clear = byCommand.get("application:clear-project-history");
    assert.equal(clear.description, "Forget the projects offered by the Recent Projects menu.");
    assert.equal(clear.context, "dialog");

    // Every action explains itself with more than a restated title.
    for (const action of actions) {
      assert.ok(action.description);
    }

    // Chrome and global commands stay out.
    assert.equal(byCommand.has("core:confirm"), false);
    assert.equal(byCommand.has("select-list:actions"), false);
    assert.equal(byCommand.has("recent-list:toggle"), false);

    await list.selectList.selectNone();
    assert.deepEqual(
      list.selectList.getAvailableActions().map(({ command }) => command),
      ["recent-list:refresh", "application:clear-project-history", "select-list:toggle-keep-open"],
    );

    const mockResult = [];
    getProjects.mock.mockImplementation(() => mockResult);
    assert.deepEqual(
      list.selectList.getAvailableActions().map(({ command }) => command),
      ["recent-list:refresh", "select-list:toggle-keep-open"],
    );
  });

  it("checks clear availability against live history without cloning stale projects", async (t) => {
    t.mock.method(lumine.history, "getProjects", () => [{ paths: [__dirname] }]);
    await list.selectListHost.show();
    const available = () =>
      list.selectList
        .getAvailableActions()
        .some(({ command }) => command === "application:clear-project-history");
    const read = lumine.history.getProjects;
    read.mock.resetCalls();
    let hasProjects = false;
    lumine.history.hasProjects = () => hasProjects;
    t.after(() => delete lumine.history.hasProjects);
    assert.equal(list.selectList.getItemCount(), 1);
    assert.equal(available(), false);
    hasProjects = true;
    assert.equal(available(), true);
    assert.equal(read.mock.callCount(), 0);
  });

  it("publishes the final change of a burst once and blocks actions on stale rows", async (t) => {
    let projects = [{ paths: [__dirname] }];
    t.mock.method(lumine.history, "getProjects", () => projects);
    const open = t.mock.method(lumine.application, "openWindow", async () => {});
    await list.selectListHost.show();
    const model = list.selectList;
    const reload = t.mock.method(model, "reload");
    projects = [{ paths: [path.dirname(__dirname)] }];
    lumine.history.didChangeProjects();
    projects = [];
    lumine.history.didChangeProjects();
    const result = await model.runAction("recent-list:open-in-new-window");
    assert.equal(result.status, "disabled");
    assert.equal(open.mock.callCount(), 0);
    assert.equal(reload.mock.callCount(), 1);
    await reload.mock.calls[0].result;
    assert.equal(model.getItemCount(), 0);
    assert.equal(model.getSelectedItem(), null);
    assert.ok(list.selectListHost.isVisible());
  });

  it("lets a reopened picker consume a queued change and cancels pending work on shutdown", async (t) => {
    let projects = [{ paths: [__dirname] }];
    t.mock.method(lumine.history, "getProjects", () => projects);
    const host = list.selectListHost;
    await host.show();
    const model = list.selectList;
    const reload = t.mock.method(model, "reload");
    projects = [{ paths: [path.dirname(__dirname)] }];
    lumine.history.didChangeProjects();
    host.hide();
    await host.show();
    assert.deepEqual(model.getSelectedItem().originalPaths, projects[0].paths);
    lumine.history.didChangeProjects();
    list.destroy();
    await Promise.resolve();
    assert.equal(reload.mock.callCount(), 0);
  });

  it("applies history changes made while another dialog covers the picker", async (t) => {
    let projects = [{ paths: [__dirname] }];
    t.mock.method(lumine.history, "getProjects", () => projects);
    await list.selectListHost.show();
    const reload = t.mock.method(list.selectList, "reload");
    const step = lumine.workspace.addInputDialog({});
    try {
      await step.show({ crumb: "Actions" });
      projects = [];
      lumine.history.didChangeProjects();
      assert.equal(reload.mock.callCount(), 0);
      assert.ok(lumine.workspace.popModal());
      await Promise.resolve();
      assert.equal(reload.mock.callCount(), 1);
      await reload.mock.calls[0].result;
      assert.equal(list.selectList.getItemCount(), 0);
    } finally {
      await step.destroy();
    }
  });

  it("shows the centralized actions picker and runs an action on the model", async (t) => {
    const getProjectsResult2 = [{ paths: [__dirname] }];
    t.mock.method(lumine.history, "getProjects", () => getProjectsResult2);
    await list.selectListHost.show();
    const item = list.selectList.getSelectedItem();

    assert.equal(await list.selectListHost.showActions(), true);

    assert.deepEqual(lumine.workspace.getModalTrail(), ["Recent", "Actions"]);
    assert.equal(lumine.workspace.popModal(), true);

    const spy = t.mock.method(list, "performAction", () => true);
    await list.selectList.runAction("recent-list:add-to-project");

    globalThis.assertCalledWith(spy, item, "add-to-project");
    assert.equal(list.selectListHost.isVisible(), false);
  });

  it("hands the paths to the project when opening in this window", (t) => {
    t.mock.method(lumine.project, "setState", () => {});
    t.mock.method(lumine.application, "openWindow", () => {});
    t.mock.method(lumine.window, "close", () => {});
    const item = { paths: [__dirname] };

    list.performAction(item, "open-in-this-window");

    globalThis.assertCalledWith(lumine.project.setState, [__dirname]);
    assert.equal(lumine.application.openWindow.mock.callCount(), 0);
    assert.equal(lumine.window.close.mock.callCount(), 0);
  });

  describe("opening in this window", () => {
    beforeEach((t) => {
      t.mock.method(lumine.project, "setState", async () => true);
      t.mock.method(lumine.application, "openWindow", () => {});
    });

    async function showProject(t) {
      const getProjectsResult3 = [{ paths: [__dirname] }];
      t.mock.method(lumine.history, "getProjects", () => getProjectsResult3);
      await list.selectListHost.show();
      return list.selectList.getSelectedItem();
    }

    it("forwards the pending switch promise and its cancellation result", async () => {
      let finish;
      const switching = new Promise((resolve) => (finish = resolve));
      lumine.project.setState.mock.mockImplementation(() => switching);

      const result = list.performAction({ paths: [__dirname] }, "open-in-this-window");

      assert.equal(result, switching);
      finish(false);
      assert.equal(await result, false);
    });

    it("propagates a restoration failure", async () => {
      const error = new Error("Unable to restore this project");
      lumine.project.setState.mock.mockImplementation(() => Promise.reject(error));

      await assert.rejects(
        list.performAction({ paths: [__dirname] }, "open-in-this-window"),
        (
          (expected) => (error) =>
            isDeepStrictEqual(error, expected)
        )(error),
      );
    });

    it("waits for the switch and deduplicates repeated picker actions", async (t) => {
      let finish;
      const mockResult2 = new Promise((resolve) => (finish = resolve));
      lumine.project.setState.mock.mockImplementation(() => mockResult2);
      await showProject(t);

      const first = list.selectList.runAction("recent-list:open-in-this-window");
      const second = list.selectList.runAction("recent-list:open-in-this-window");
      await conditionPromise(() => lumine.project.setState.mock.callCount() === 1);

      assert.equal(list.selectListHost.isVisible(), true);
      finish(true);
      await Promise.all([first, second]);
      assert.equal(lumine.project.setState.mock.callCount(), 1);
      assert.equal(list.selectListHost.isVisible(), false);
    });

    it("returns an unchanged-window result and applies the picker's close disposition", async (t) => {
      lumine.project.setState.mock.mockImplementation(async () => false);
      t.mock.method(lumine.window, "close", () => {});
      await showProject(t);

      const completed = await list.selectList.runAction("recent-list:open-in-this-window");

      assert.equal(completed.status, "success");
      assert.deepEqual(completed.value, [false]);
      assert.deepEqual(globalThis.callArgs(lumine.project.setState), [[[__dirname]]]);
      assert.equal(lumine.application.openWindow.mock.callCount(), 0);
      assert.equal(lumine.window.close.mock.callCount(), 0);
      assert.equal(list.selectListHost.isVisible(), false);
    });

    it("keeps the picker open when restoration fails", async (t) => {
      const error = new Error("Project restoration failed");
      lumine.project.setState.mock.mockImplementation(() => Promise.reject(error));
      await showProject(t);

      await assert.rejects(
        list.selectList.runAction("recent-list:open-in-this-window"),
        (
          (expected) => (error) =>
            isDeepStrictEqual(error, expected)
        )(error),
      );

      assert.equal(list.selectListHost.isVisible(), true);
    });

    it("awaits the chooser and keeps the recent list visible when it cancels", async (t) => {
      await showProject(t);
      let finish;
      const chooser = new Promise((resolve) => (finish = resolve));
      const choose = t.mock.fn(() => chooser);
      const lease = lumine.packages.serviceHub.provide("launcher", "1.0.0", { open: choose });
      try {
        const opening = list.selectList.runAction("recent-list:open");
        await conditionPromise(() => choose.mock.callCount() === 1);
        assert.equal(list.selectList.isActionPending("recent-list:open"), true);
        finish();
        const result = await opening;
        assert.equal(result.status, "success");
        assert.deepEqual(result.value, [undefined]);
        assert.equal(list.selectListHost.isVisible(), true);
      } finally {
        finish();
        lease.dispose();
      }
      assert.equal(lumine.project.setState.mock.callCount(), 0);
      assert.equal(lumine.application.openWindow.mock.callCount(), 0);
    });
  });

  it("adds all selected project roots in one path change", (t) => {
    t.mock.method(lumine.project, "addPaths", () => {});
    t.mock.method(lumine.project, "addPath", () => {});
    const roots = [__dirname, path.dirname(__dirname)];

    assert.equal(list.performAction({ paths: roots }, "add-to-project"), true);

    assert.deepEqual(globalThis.callArgs(lumine.project.addPaths), [[roots, { mustExist: true }]]);
    assert.equal(lumine.project.addPath.mock.callCount(), 0);
  });

  describe("removing a recent project", () => {
    let projects, model, completeRemoval;

    beforeEach(async (t) => {
      projects = ["outside", "kept-a", "kept-b", "kept-c", "kept-d"].map((name) => ({
        paths: [path.join(__dirname, name)],
      }));
      t.mock.method(lumine.history, "getProjects", () => projects);
      t.mock.method(
        lumine.history,
        "removeProject",
        (paths) =>
          new Promise((resolve) => {
            completeRemoval = () => {
              projects = projects.filter(
                (project) => !project.paths.every((p) => paths.includes(p)),
              );
              lumine.history.didChangeProjects();
              resolve();
            };
          }),
      );
      await list.selectListHost.show();
      model = list.selectList;
      await model.setQuery("kept");
      await model.selectIndex(1);
    });

    it("coalesces the history event and preserves the filtered position and scroll", async (t) => {
      const item = model.getSelectedItem();
      const next = model.getFilteredItems()[2];
      let scrollTop = 100;
      t.mock.method(model, "getScrollTop", () => scrollTop);
      t.mock.method(model, "setScrollTop");
      t.mock.method(model, "setItems");
      t.mock.method(model, "selectIndex");
      t.mock.method(model, "reload");

      const removal = list.deleteSelected(item);
      assert.equal(model.getSelectedItem(), item);
      assert.equal(model.setItems.mock.callCount(), 0);
      scrollTop = 137;
      completeRemoval();
      await removal;

      assert.deepEqual(globalThis.callArgs(lumine.history.removeProject), [[item.originalPaths]]);
      assert.equal(model.reload.mock.callCount(), 0);
      assert.equal(model.setItems.mock.callCount(), 1);
      assert.equal(model.selectIndex.mock.callCount(), 0);
      assert.equal(model.getQuery(), "kept");
      assert.equal(model.getSelectedIndex(), 1);
      assert.deepEqual(model.getSelectedItem().originalPaths, next.originalPaths);
      globalThis.assertCalledWith(model.setScrollTop, 137);
      assert.equal(list.selectListHost.isVisible(), true);
    });

    it("selects the preceding filtered row when deleting the last match", async () => {
      await model.selectIndex(model.getFilteredItems().length - 1);
      const item = model.getSelectedItem();
      const previous = model.getFilteredItems().at(-2);

      const removal = list.deleteSelected(item);
      completeRemoval();
      await removal;

      assert.deepEqual(model.getSelectedItem().originalPaths, previous.originalPaths);
      assert.equal(model.getSelectedIndex(), model.getFilteredItems().length - 1);
    });

    it("keeps the selected project when deleting a different filtered row", async () => {
      const selectedId = model.getSelectedItemId();
      const item = model.getFilteredItems()[0];

      const removal = list.deleteSelected(item);
      completeRemoval();
      await removal;

      assert.equal(model.getSelectedItemId(), selectedId);
      assert.equal(model.getSelectedIndex(), 0);
    });

    it("finishes the history removal after the package is deactivated", async (t) => {
      const item = model.getSelectedItem();
      t.mock.method(model, "setItems");
      t.mock.method(list, "loadItems");
      const removal = list.deleteSelected(item);

      await lumine.packages.deactivatePackage("recent-list");
      completeRemoval();
      await removal;

      assert.deepEqual(globalThis.callArgs(lumine.history.removeProject), [[item.originalPaths]]);
      assert.equal(
        projects.some((project) => project.paths[0] === item.originalPaths[0]),
        false,
      );
      assert.equal(list.loadItems.mock.callCount(), 0);
      assert.equal(model.setItems.mock.callCount(), 0);
    });

    it("finishes the history removal without updating a destroyed picker model", async (t) => {
      const item = model.getSelectedItem();
      t.mock.method(model, "setItems");
      t.mock.method(list, "loadItems");
      const removal = list.deleteSelected(item);

      await model.destroy();
      completeRemoval();
      await removal;

      assert.equal(
        projects.some((project) => project.paths[0] === item.originalPaths[0]),
        false,
      );
      assert.equal(list.loadItems.mock.callCount(), 0);
      assert.equal(model.setItems.mock.callCount(), 0);
    });

    it("keeps the original rows and selection when history removal fails", async (t) => {
      const item = model.getSelectedItem();
      const originalRows = model.getFilteredItems().slice();
      const error = new Error("Unable to persist recent-project history");
      lumine.history.removeProject.mock.mockImplementation(() => Promise.reject(error));
      t.mock.method(model, "setItems");
      t.mock.method(model, "setScrollTop");

      await assert.rejects(
        list.deleteSelected(item),
        (
          (expected) => (error) =>
            isDeepStrictEqual(error, expected)
        )(error),
      );

      assert.deepEqual(model.getFilteredItems(), originalRows);
      assert.equal(model.getSelectedItem(), item);
      assert.equal(model.setItems.mock.callCount(), 0);
      assert.equal(model.setScrollTop.mock.callCount(), 0);
    });

    it("keeps a changed query and its selected result while removal is pending", async (t) => {
      const item = model.getSelectedItem();
      const removal = list.deleteSelected(item);
      await model.setQuery("kept-d");
      const chosen = model.getSelectedItem();
      t.mock.method(model, "selectIndex");
      t.mock.method(model, "setScrollTop");

      completeRemoval();
      await removal;

      assert.equal(model.getQuery(), "kept-d");
      assert.deepEqual(model.getSelectedItem().originalPaths, chosen.originalPaths);
      assert.equal(model.selectIndex.mock.callCount(), 0);
      assert.equal(model.setScrollTop.mock.callCount(), 0);
    });

    it("keeps a user's newer selection while removal is pending", async (t) => {
      const item = model.getSelectedItem();
      const removal = list.deleteSelected(item);
      await model.selectIndex(3);
      const chosen = model.getSelectedItem();
      t.mock.method(model, "selectIndex");
      t.mock.method(model, "setScrollTop");

      completeRemoval();
      await removal;

      assert.deepEqual(model.getSelectedItem().originalPaths, chosen.originalPaths);
      assert.equal(model.selectIndex.mock.callCount(), 0);
      assert.equal(model.setScrollTop.mock.callCount(), 0);
    });

    it("refreshes a reopened picker without applying the old removal's position", async (t) => {
      const item = model.getSelectedItem();
      const oldSession = model.getActionContext().sessionId;
      const oldSelection = model.getSelectedItemId();
      const removal = list.deleteSelected(item);
      const finish = () => {
        const complete = completeRemoval;
        completeRemoval = null;
        complete?.();
      };
      try {
        list.selectListHost.hide();
        await list.selectListHost.show();
        await model.setQuery("kept");
        await model.selectIndex(1);
        assert.notEqual(model.getActionContext().sessionId, oldSession);
        assert.equal(model.getSelectedItemId(), oldSelection);
        const setItems = t.mock.method(model, "setItems");
        const scroll = t.mock.method(model, "setScrollTop");

        finish();
        await removal;

        assert.equal(setItems.mock.callCount(), 1);
        assert.equal(setItems.mock.calls.at(-1).arguments[1], undefined);
        assert.ok(
          !model
            .getFilteredItems()
            .map((entry) => list.projectId(entry))
            .includes(oldSelection),
        );
        assert.equal(model.getQuery(), "kept");
        assert.equal(scroll.mock.callCount(), 0);
      } finally {
        finish();
        await Promise.allSettled([removal]);
      }
    });

    it("does not restore old scroll after reopening during a removal's render", async (t) => {
      const item = model.getSelectedItem();
      const oldSession = model.getActionContext().sessionId;
      const setItems = model.setItems.bind(model);
      const rendered = Promise.withResolvers();
      const finishRender = Promise.withResolvers();
      t.mock.method(model, "setItems", (items, options) => {
        const updating = setItems(items, options);
        if (options?.selection?.mode !== "preserve-position") return updating;
        rendered.resolve(updating);
        return Promise.all([updating, finishRender.promise]);
      });
      t.mock.method(model, "getScrollTop", () => 137);
      const removal = list.deleteSelected(item);
      completeRemoval();
      try {
        await Promise.race([
          rendered.promise,
          removal.then(() => {
            throw new Error("History removal did not enter the delayed render.");
          }),
        ]);
        const intendedId = model.getSelectedItemId();
        list.selectListHost.hide();
        await list.selectListHost.show();
        await model.setQuery("kept");
        const sameRow = model
          .getFilteredItems()
          .find((entry) => list.projectId(entry) === intendedId);
        if (!sameRow) throw new Error("The reopened picker does not contain the intended row.");
        await model.selectItem(sameRow);
        assert.notEqual(model.getActionContext().sessionId, oldSession);
        assert.equal(model.getSelectedItemId(), intendedId);
        const scroll = t.mock.method(model, "setScrollTop");

        finishRender.resolve();
        await removal;

        assert.equal(model.getSelectedItemId(), intendedId);
        assert.equal(scroll.mock.callCount(), 0);
      } finally {
        finishRender.resolve();
        await Promise.allSettled([removal]);
      }
    });

    it("keeps a user's selection and scroll while the refreshed rows render", async (t) => {
      const item = model.getSelectedItem();
      const setItems = model.setItems.bind(model);
      let finishRender;
      const pendingRender = new Promise((resolve) => (finishRender = resolve));
      t.mock.method(model, "setItems", (...args) =>
        Promise.all([setItems(...args), pendingRender]),
      );
      t.mock.method(model, "getScrollTop", () => 137);
      t.mock.method(model, "setScrollTop");

      const removal = list.deleteSelected(item);
      completeRemoval();
      await conditionPromise(() => model.setItems.mock.callCount() === 1);
      await model.selectIndex(0);
      const chosen = model.getSelectedItem();
      finishRender();
      await removal;

      assert.deepEqual(model.getSelectedItem().originalPaths, chosen.originalPaths);
      assert.equal(model.setScrollTop.mock.callCount(), 0);
    });

    it("keeps a changed query while the refreshed rows render", async (t) => {
      const item = model.getSelectedItem();
      const setItems = model.setItems.bind(model);
      let finishRender;
      const pendingRender = new Promise((resolve) => (finishRender = resolve));
      t.mock.method(model, "setItems", (...args) =>
        Promise.all([setItems(...args), pendingRender]),
      );
      t.mock.method(model, "setScrollTop");

      const removal = list.deleteSelected(item);
      completeRemoval();
      await conditionPromise(() => model.setItems.mock.callCount() === 1);
      await model.setQuery("kept-d");
      const chosen = model.getSelectedItem();
      finishRender();
      await removal;

      assert.equal(model.getQuery(), "kept-d");
      assert.deepEqual(model.getSelectedItem().originalPaths, chosen.originalPaths);
      assert.equal(model.setScrollTop.mock.callCount(), 0);
    });

    it("includes a history change received while the removal's refreshed rows render", async (t) => {
      const item = model.getSelectedItem();
      const next = model.getFilteredItems()[2];
      const setItems = model.setItems.bind(model);
      let finishRender;
      const pendingRender = new Promise((resolve) => (finishRender = resolve));
      t.mock.method(model, "setItems", (...args) =>
        Promise.all([setItems(...args), pendingRender]),
      );
      t.mock.method(model, "reload");

      const removal = list.deleteSelected(item);
      completeRemoval();
      await conditionPromise(() => model.setItems.mock.callCount() === 1);
      const lateProject = { paths: [path.join(__dirname, "kept-late")] };
      projects = [lateProject, ...projects];
      lumine.history.didChangeProjects();
      finishRender();
      await removal;

      assert.ok(
        model
          .getFilteredItems()
          .some((entry) => isDeepStrictEqual(entry.originalPaths, lateProject.paths)),
      );
      assert.equal(model.setItems.mock.callCount(), 2);
      assert.equal(model.reload.mock.callCount(), 0);
      assert.equal(model.getQuery(), "kept");
      assert.deepEqual(model.getSelectedItem().originalPaths, next.originalPaths);
    });
  });
});
