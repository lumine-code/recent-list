const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { CompositeDisposable } = require("lumine");

describe("recent-list standard opening gestures", () => {
  const primaryClick = process.platform === "darwin" ? { metaKey: true } : { ctrlKey: true };
  let owner, host, model, items, scratch, alphaPath, betaPath, extraPath, leases, external, open;

  beforeEach(async (t) => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    scratch = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), "recent-list-gestures-")),
    );
    alphaPath = path.join(scratch, "Alpha");
    betaPath = path.join(scratch, "Beta");
    extraPath = path.join(scratch, "Extra");
    for (const directory of [alphaPath, betaPath, extraPath]) fs.mkdirSync(directory);
    leases = new CompositeDisposable();
    const main = (await lumine.packages.activatePackage("recent-list")).mainModule;
    owner = main.recentList;
    items = [
      { paths: [alphaPath], texts: [alphaPath], originalPaths: [alphaPath] },
      {
        paths: [betaPath, extraPath],
        texts: [betaPath, extraPath],
        originalPaths: [betaPath, extraPath],
      },
    ];
    const loadItemsResult = items;
    t.mock.method(owner, "loadItems", () => loadItemsResult);
    host = owner.ensureSelectList();
    external = {
      openExternal: t.mock.fn(async () => ""),
      showInFolder: t.mock.fn(async () => ""),
    };
    owner.openExternalService = external;
    t.mock.method(lumine.application, "openWindow", async () => {});
    open = t.mock.method(lumine.workspace, "open");
    model = host.getModel();
    await host.show();
    await model.selectItem(items[0]);
  });

  afterEach(async () => {
    leases.dispose();
    owner.openExternalService = null;
    await lumine.packages.deactivatePackage("recent-list");
    await host.destroy();
    for (const editor of lumine.workspace.getTextEditors()) {
      if (editor.getPath()?.startsWith(scratch + path.sep)) editor.destroy();
    }
    await lumine.fileWatchClient.settlePendingTeardown();
    const relative = path.relative(fs.realpathSync.native(os.tmpdir()), scratch);
    if (
      !relative ||
      path.isAbsolute(relative) ||
      relative === ".." ||
      relative.startsWith(".." + path.sep)
    )
      throw new Error("Gesture fixture escaped the private temporary directory");
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  function targetRow(item) {
    const id = model.getItemId(item);
    const index = model.getDisplayedItems().findIndex((current) => model.getItemId(current) === id);
    return model.getElement().querySelectorAll('[role="option"]')[index];
  }

  function nextAction() {
    return new Promise((resolve) => {
      const lease = model.onDidFinishAction((result) => {
        lease.dispose();
        resolve(result);
      });
    });
  }

  async function click(item, modifiers) {
    const finished = nextAction();
    targetRow(item)
      .querySelector(".primary-line")
      .dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          button: 0,
          ...modifiers,
        }),
      );
    const result = await finished;
    await flushMicrotasks();
    return result;
  }

  function provideLauncher(t, open = t.mock.fn(async () => {})) {
    const lease = lumine.packages.serviceHub.provide("launcher", "1.0.0", { open });
    leases.add(lease);
    return { open, lease };
  }

  it("keeps Alt-click choosing an opener and Cmd/Ctrl-click opening the clicked project here", async (t) => {
    const { open: choose } = provideLauncher(t);
    const result = await click(items[1], { altKey: true });
    assert.equal(result.status, "success");
    assert.equal(result.command, "recent-list:open");
    assert.deepEqual(
      choose.mock.calls.map((call) => call.arguments),
      [
        [
          {
            pane: lumine.workspace.getMainWindow().getEditorContainer().getActivePane(),
            project: { paths: [betaPath, extraPath] },
          },
        ],
      ],
    );
    assert.equal(open.mock.callCount(), 0);
    assert.equal(lumine.application.openWindow.mock.callCount(), 0);
    assert.equal(external.openExternal.mock.callCount(), 0);

    const switching = t.mock.method(lumine.project, "setState", async () => true);
    await model.selectItem(items[0]);
    const current = await click(items[1], primaryClick);
    assert.equal(current.command, "recent-list:open-in-this-window");
    assert.equal(current.status, "success");
    assert.deepEqual(
      switching.mock.calls.map((call) => call.arguments),
      [[[betaPath, extraPath]]],
    );
    assert.equal(choose.mock.callCount(), 1);
    assert.equal(lumine.application.openWindow.mock.callCount(), 0);
    assert.equal(open.mock.callCount(), 0);
    assert.equal(external.openExternal.mock.callCount(), 0);
    assert.equal(external.showInFolder.mock.callCount(), 0);
  });

  it("opens the selected item chooser through Alt-Enter", async (t) => {
    const { open: choose } = provideLauncher(t);
    await model.selectItem(items[1]);
    const finished = nextAction();
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(event, "target", { value: model.getQueryEditor().getElement() });
    lumine.keymaps.handleKeyboardEvent(event);
    const result = await finished;
    assert.equal(result.command, "recent-list:open");
    assert.deepEqual(
      choose.mock.calls.map((call) => call.arguments),
      [
        [
          {
            pane: lumine.workspace.getMainWindow().getEditorContainer().getActivePane(),
            project: { paths: [betaPath, extraPath] },
          },
        ],
      ],
    );
    assert.equal(open.mock.callCount(), 0);
    assert.equal(lumine.application.openWindow.mock.callCount(), 0);
  });

  it("Ctrl-Alt-clicks only the external action for the clicked item", async () => {
    const result = await click(items[1], { ctrlKey: true, altKey: true });
    assert.equal(result.command, "recent-list:open-external");
    assert.equal(result.status, "success");
    assert.deepEqual(
      external.openExternal.mock.calls.map((call) => call.arguments),
      [[betaPath], [extraPath]],
    );
    assert.equal(external.showInFolder.mock.callCount(), 0);
    assert.equal(open.mock.callCount(), 0);
    assert.equal(lumine.application.openWindow.mock.callCount(), 0);
  });

  it("Alt-Shift-clicks only the reveal action for the clicked item", async () => {
    const result = await click(items[1], { altKey: true, shiftKey: true });
    assert.equal(result.command, "recent-list:show-in-folder");
    assert.equal(result.status, "success");
    assert.deepEqual(
      external.showInFolder.mock.calls.map((call) => call.arguments),
      [[betaPath], [extraPath]],
    );
    assert.equal(external.openExternal.mock.callCount(), 0);
    assert.equal(open.mock.callCount(), 0);
    assert.equal(lumine.application.openWindow.mock.callCount(), 0);
  });

  it("retains the picker and its native error after chooser failure", async (t) => {
    const error = new Error("Chooser failed");
    provideLauncher(
      t,
      t.mock.fn(() => Promise.reject(error)),
    );
    const result = await click(items[1], { altKey: true });
    assert.equal(result.status, "error");
    assert.deepEqual(model.getStatus(), { type: "error", message: "Chooser failed" });
    assert.equal(host.isVisible(), true);
    assert.equal(open.mock.callCount(), 0);
    assert.equal(lumine.application.openWindow.mock.callCount(), 0);
  });

  it("uses the last live provider and retires only the disposed edge", async (t) => {
    const first = provideLauncher(t);
    const second = provideLauncher(t);
    await click(items[1], { altKey: true });
    assert.equal(first.open.mock.callCount(), 0);
    assert.equal(second.open.mock.callCount(), 1);

    first.lease.dispose();
    const third = provideLauncher(t);
    await click(items[1], { altKey: true });
    assert.equal(third.open.mock.callCount(), 1);
    assert.equal(second.open.mock.callCount(), 1);

    third.lease.dispose();
    await click(items[1], { altKey: true });
    assert.equal(first.open.mock.callCount(), 0);
    assert.equal(second.open.mock.callCount(), 2);
    assert.equal(third.open.mock.callCount(), 1);

    second.lease.dispose();
    const retired = await click(items[1], { altKey: true });
    assert.equal(retired.status, "error");
    assert.equal(first.open.mock.callCount(), 0);
  });

  it("keeps the picker open when Launcher is unavailable", async () => {
    const result = await click(items[1], { altKey: true });
    assert.equal(result.status, "error");
    assert.deepEqual(model.getStatus(), {
      type: "error",
      message: "The Launcher package is not available.",
    });
    assert.equal(host.isVisible(), true);
    assert.equal(lumine.packages.isPackageActive("launcher"), false);
    assert.equal(lumine.application.openWindow.mock.callCount(), 0);
  });

  it("removes modifier listeners when a filtered row is retired", async (t) => {
    const { open: choose } = provideLauncher(t);
    const retired = targetRow(items[1]);
    await model.setQuery("Alpha");
    const event = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      altKey: true,
    });
    retired.querySelector(".primary-line").dispatchEvent(event);
    await flushMicrotasks();
    assert.equal(event.defaultPrevented, false);
    assert.equal(choose.mock.callCount(), 0);
    assert.equal(open.mock.callCount(), 0);
    assert.equal(external.openExternal.mock.callCount(), 0);
  });

  it("resolves opening keys and preserves a cancelled current-window request", async (t) => {
    const input = model.getQueryEditor().getElement();
    for (const [keystrokes, command] of [
      ["alt-enter", "recent-list:open"],
      [
        process.platform === "darwin" ? "cmd-enter" : "ctrl-enter",
        "recent-list:open-in-this-window",
      ],
      ["ctrl-alt-enter", "recent-list:open-external"],
      ["alt-shift-enter", "recent-list:show-in-folder"],
    ])
      assert.equal(
        lumine.keymaps.findKeyBindings({ target: input, keystrokes })[0]?.command,
        command,
      );

    const switching = t.mock.method(lumine.project, "setState", async () => false);
    await model.selectItem(items[1]);
    const finished = nextAction();
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      ctrlKey: process.platform !== "darwin",
      metaKey: process.platform === "darwin",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(event, "target", { value: input });
    lumine.keymaps.handleKeyboardEvent(event);
    const result = await finished;
    assert.equal(result.command, "recent-list:open-in-this-window");
    assert.equal(result.status, "success");
    assert.deepEqual(result.value, [false]);
    assert.deepEqual(
      switching.mock.calls.map((call) => call.arguments),
      [[[betaPath, extraPath]]],
    );
    assert.equal(lumine.application.openWindow.mock.callCount(), 0);
    assert.equal(open.mock.callCount(), 0);
  });

  it("reports a failed system action in the native picker", async () => {
    const mockFailure = new Error("System action failed");
    external.showInFolder.mock.mockImplementation(() => Promise.reject(mockFailure));
    const result = await click(items[1], { altKey: true, shiftKey: true });
    assert.equal(result.status, "error");
    assert.deepEqual(model.getStatus(), { type: "error", message: "System action failed" });
    assert.equal(host.isVisible(), true);
  });

  it("uses Ctrl-Shift-click only to select the clicked row", async (t) => {
    const actions = t.mock.fn();
    const lease = model.onDidFinishAction(actions);
    const event = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      shiftKey: true,
      ctrlKey: true,
    });
    targetRow(items[1]).querySelector(".primary-line").dispatchEvent(event);
    await flushMicrotasks();
    lease.dispose();
    assert.equal(model.getItemId(model.getSelectedItem()), model.getItemId(items[1]));
    assert.equal(event.defaultPrevented, true);
    assert.equal(actions.mock.callCount(), 0);
    assert.equal(host.isVisible(), true);
    assert.equal(lumine.application.openWindow.mock.callCount(), 0);
    assert.equal(open.mock.callCount(), 0);
    assert.equal(external.openExternal.mock.callCount(), 0);
    assert.equal(external.showInFolder.mock.callCount(), 0);
  });

  it("restores Add to Project without Open Pending or the obsolete reveal alias", async () => {
    const input = model.getQueryEditor().getElement();
    assert.equal(
      lumine.commands
        .findCommands({ target: input })
        .some(({ name }) => name === "recent-list:open-pending"),
      false,
    );
    assert.equal(
      lumine.keymaps.findKeyBindings({ target: input, keystrokes: "shift-enter" })[0]?.command,
      "recent-list:add-to-project",
    );
    assert.equal(
      lumine.keymaps
        .findKeyBindings({ target: input, keystrokes: "ctrl-shift-enter" })
        .some((binding) => binding.command.startsWith("recent-list:")),
      false,
    );

    const previousPaths = lumine.project.getPaths();
    await model.selectItem(items[0]);
    try {
      const finished = nextAction();
      const event = new MouseEvent("click", {
        button: 0,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      targetRow(items[1]).querySelector(".primary-line").dispatchEvent(event);
      const result = await finished;
      assert.equal(result.status, "success");
      assert.equal(result.command, "recent-list:add-to-project");
      for (const directory of [betaPath, extraPath])
        assert.ok(lumine.project.getPaths().includes(directory));
      assert.equal(host.isVisible(), false);
      assert.equal(lumine.application.openWindow.mock.callCount(), 0);
    } finally {
      lumine.project.setPaths(previousPaths);
      await lumine.fileWatchClient.settlePendingTeardown();
    }
  });
});
