const path = require("node:path");

describe("window-local recent-list dialogs", () => {
  beforeEach(async () => {
    jasmine.useRealClock();
    jasmine.attachToDOM(lumine.workspace.getElement());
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
    expect(localHost.isVisible()).toBe(true);
    expect(remoteHost.isVisible()).toBe(true);
    expect(remoteHost.getModel().getElement().ownerDocument).toBe(extra.getDocument());
    await localHost.getModel().setQuery("first");
    await remoteHost.getModel().setQuery("second");
    expect(localHost.getModel().getQuery()).toBe("first");
    expect(remoteHost.getModel().getQuery()).toBe("second");
    await workspace.attachWindow(extra);
    expect(main.windows.has(extra)).toBe(false);
    expect(localHost.getModel().getQuery()).toBe("first");
  });

  it("prevents path insertion into an editor moved out of the dialog's window", async () => {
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
    expect(action.enabled()).toBeTrue();

    const destination = extra.getEditorContainer().getActivePane();
    originalPane.moveItemToPane(editor, destination, 0);
    expect(workspace.paneForItem(editor)).toBe(destination);
    const readPaths = spyOn(view, "prepareData").and.callThrough();

    expect(action.enabled()).toBeFalse();
    expect(view.performAction({ paths: [__dirname] }, "insert-paths")).toBeFalse();
    expect(readPaths).not.toHaveBeenCalled();
    expect(editor.getText()).toBe("");
  });

  it("requests Launcher with every project folder and the auxiliary window's active pane", async () => {
    const workspace = lumine.workspace;
    const paths = [path.dirname(__dirname), __dirname];
    spyOn(lumine.history, "getProjects").and.returnValue([{ paths }]);
    const open = jasmine.createSpy("open").and.resolveTo(undefined);
    const launcher = lumine.packages.serviceHub.provide("launcher", "1.0.0", {
      open,
      create: jasmine.createSpy("create"),
    });
    try {
      const extra = await workspace.openEditorWindow({ show: false });
      const pane = extra.getEditorContainer().getActivePane().splitRight({ activate: false });
      const editor = workspace.buildTextEditor();
      pane.activateItem(editor, { activatePane: true });
      await lumine.commands.dispatch(editor.getElement(), "recent-list:toggle");
      const main = lumine.packages.getActivePackage("recent-list").mainModule;
      const host = main.forWindow(extra).ensureSelectList();
      spyOn(workspace, "getFocusedWindow").and.returnValue(workspace.getMainWindow());

      const result = await host.getModel().runAction("recent-list:open");

      expect(result.status).toBe("success");
      expect(open).toHaveBeenCalledOnceWith({ pane, project: { paths } });
      expect(host.isVisible()).toBeTrue();
    } finally {
      launcher.dispose();
    }
  });
});
