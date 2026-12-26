const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Recent picker insertion availability", () => {
  let view, editor;
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    const main = (await lumine.packages.activatePackage("recent-list")).mainModule;
    view = main.forWindow(lumine.workspace.getMainWindow());
    editor = await lumine.workspace.open();
  });
  it("requires a live editable captured editor", () => {
    const action = view
      .projectActions()
      .find((action) => action.command === "recent-list:insert-paths");
    view.openingEditor = null;
    assert.equal(action.enabled(), false);
    view.openingEditor = editor;
    assert.equal(action.enabled(), true);
    editor.setReadOnly(true);
    assert.equal(action.enabled(), false);
  });
});
