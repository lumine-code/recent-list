const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("window-local recent-list dialogs", () => {
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage("recent-list");
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("recent-list");
    await lumine.workspace.discardEditorWindows();
  });
  it("keeps concurrent queries in their own native documents and releases the closing host", async () => {
    const workspace = lumine.workspace;
    const mainWindow = workspace.getMainWindow();
    const first = await workspace.open();
    const extra = await workspace.openEditorWindow({ show: false });
    const second = workspace.buildTextEditor();
    extra.getEditorContainer().getActivePane().activateItem(second, { activatePane: true });
    await lumine.commands.dispatch(first.getElement(), "recent-list:toggle");
    await lumine.commands.dispatch(second.getElement(), "recent-list:toggle");
    const main = lumine.packages.getActivePackage("recent-list").mainModule;
    const localHost = main.forWindow(mainWindow).ensureSelectList();
    const remoteHost = main.forWindow(extra).ensureSelectList();
    assert.equal(localHost.isVisible(), true);
    assert.equal(remoteHost.isVisible(), true);
    assert.equal(remoteHost.getModel().getElement().ownerDocument, extra.getDocument());
    await localHost.getModel().setQuery("first");
    await remoteHost.getModel().setQuery("second");
    assert.equal(localHost.getModel().getQuery(), "first");
    assert.equal(remoteHost.getModel().getQuery(), "second");
    await workspace.attachWindow(extra);
    assert.equal(main.windows.has(extra), false);
    assert.equal(localHost.getModel().getQuery(), "first");
  });

  it("prevents path insertion into an editor moved out of the dialog's window", async (t) => {
    const workspace = lumine.workspace;
    const mainWindow = workspace.getMainWindow();
    const main = lumine.packages.getActivePackage("recent-list").mainModule;
    const view = main.forWindow(mainWindow);
    const editor = await workspace.open();
    const originalPane = workspace.paneForItem(editor);
    const extra = await workspace.openEditorWindow({ show: false });
    view.openingEditor = editor;
    const action = view
      .projectActions()
      .find(({ command }) => command === "recent-list:insert-paths");
    assert.equal(action.enabled(), true);

    const destination = extra.getEditorContainer().getActivePane();
    originalPane.moveItemToPane(editor, destination, 0);
    assert.equal(workspace.paneForItem(editor), destination);
    const readPaths = t.mock.method(view, "prepareData");

    assert.equal(action.enabled(), false);
    assert.equal(view.performAction({ paths: [__dirname] }, "insert-paths"), false);
    assert.equal(readPaths.mock.callCount(), 0);
    assert.equal(editor.getText(), "");
  });

  it("requests Launcher with every project folder and the auxiliary window's active pane", async (t) => {
    const workspace = lumine.workspace;
    const paths = [path.dirname(__dirname), __dirname];
    const getProjectsResult = [{ paths }];
    t.mock.method(lumine.history, "getProjects", () => getProjectsResult);
    const mockResult = undefined;
    const open = t.mock.fn(async () => mockResult);
    const launcher = lumine.packages.serviceHub.provide("launcher", "1.0.0", {
      open,
      create: t.mock.fn(),
    });
    try {
      const extra = await workspace.openEditorWindow({ show: false });
      const pane = extra.getEditorContainer().getActivePane().splitRight({ activate: false });
      const editor = workspace.buildTextEditor();
      pane.activateItem(editor, { activatePane: true });
      await lumine.commands.dispatch(editor.getElement(), "recent-list:toggle");
      const main = lumine.packages.getActivePackage("recent-list").mainModule;
      const host = main.forWindow(extra).ensureSelectList();
      const getFocusedWindowResult = workspace.getMainWindow();
      t.mock.method(workspace, "getFocusedWindow", () => getFocusedWindowResult);

      const result = await host.getModel().runAction("recent-list:open");

      assert.equal(result.status, "success");
      assert.deepEqual(
        open.mock.calls.map((call) => call.arguments),
        [[{ pane, project: { paths } }]],
      );
      assert.equal(host.isVisible(), true);
    } finally {
      launcher.dispose();
    }
  });
});
