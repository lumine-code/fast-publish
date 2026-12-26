const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { CompositeDisposable } = require("lumine");
describe("Fast Publish command availability", () => {
  let main, target, leases, snapshot, paths;
  beforeEach(async (t) => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("fast-publish")).mainModule;
    target = document.createElement("div");
    target.className = "tree-view";
    lumine.workspace.getElement().appendChild(target);
    leases = new CompositeDisposable();
    snapshot = { entries: [] };
    const selectedPaths = [__dirname];
    paths = t.mock.fn(() => selectedPaths);
    leases.add(
      main.consumeTreeViewSelection({
        getEntryForTarget: () => null,
        getSelectionSnapshot: () => snapshot,
        selectedPaths: paths,
      }),
    );
  });
  afterEach(() => {
    leases.dispose();
    target.remove();
  });
  it("uses cached folders and disables competing releases while permitting Stop", async (t) => {
    const has = (id) => lumine.commands.canDispatch(target, "fast-publish:" + id);
    assert.equal(has("git-patch"), false);
    assert.equal(has("stop"), false);
    snapshot = { entries: [{ path: __dirname, kind: "directory" }] };
    assert.equal(has("git-patch"), true);
    assert.equal(paths.mock.callCount(), 0);
    let finish;
    const pending = new Promise((resolve) => (finish = resolve)),
      publish = t.mock.fn(() => pending);
    const running = main.forSelected(publish)({ target });
    assert.equal(has("git-patch"), false);
    assert.equal(has("stop"), true);
    await main.forSelected(publish)({ target });
    assert.equal(publish.mock.callCount(), 1);
    finish();
    await running;
    assert.equal(paths.mock.callCount(), 0);
    assert.equal(has("git-patch"), true);
    assert.equal(has("stop"), false);
  });
});
