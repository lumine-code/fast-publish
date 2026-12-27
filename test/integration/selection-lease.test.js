const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Fast Publish selection service leases", () => {
  let main, hub, consumer, providers, tree;
  const paths = [__dirname, require("node:path").dirname(__dirname)];
  beforeEach(async (t) => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("fast-publish")).mainModule;
    hub = new lumine.packages.serviceHub.constructor();
    consumer = hub.consume("tree-view.selection", "^1.0.0", (provider, delivery) =>
      main.consumeTreeViewSelection(provider, delivery),
    );
    providers = [];
    tree = document.createElement("div");
    tree.className = "tree-view";
    lumine.workspace.getElement().appendChild(tree);
    // Mock the complete release boundary before dispatch: no write/tag/push runs.
    t.mock.method(main, "publish", async () => {});
  });
  afterEach(async () => {
    consumer.dispose();
    providers.forEach((provider) => provider.dispose());
    await lumine.packages.deactivatePackage("fast-publish");
  });
  function selection(...paths) {
    const entries = paths.map((path) => ({ path, kind: "directory" }));
    return { getEntryForTarget: () => null, getSelectionSnapshot: () => ({ entries }) };
  }

  function provide(value) {
    const registration = hub.provide("tree-view.selection", "1.0.0", value);
    providers.push(registration);
    return registration;
  }

  it("keeps the original publish targets when a command update fails", (t) => {
    provide(selection(...paths));
    const failure = new Error("Command refresh failed");
    const refresh = t.mock.method(lumine.commands, "invalidateAvailability", () => {
      throw failure;
    });
    try {
      assert.throws(
        () => provide(selection(__dirname)),
        (error) => error === failure,
      );
    } finally {
      refresh.mock.restore();
    }
    assert.deepEqual(main.getPublishPaths(tree), paths);
  });

  it("keeps batch selection when one of two shared payload leases ends", async () => {
    const service = selection(...paths);
    const first = provide(service);
    provide(service);
    first.dispose();

    await lumine.commands.dispatch(tree, "fast-publish:git-patch");

    assert.deepEqual(
      globalThis.callArgs(main.publish),
      paths.map((selected) => [selected, "patch"]),
    );
  });

  it("restores a previous live distinct selector when the latest provider ends", async () => {
    provide(selection(...paths));
    const latest = provide(selection(__dirname));
    latest.dispose();

    await lumine.commands.dispatch(tree, "fast-publish:git-minor");

    assert.deepEqual(
      globalThis.callArgs(main.publish),
      paths.map((selected) => [selected, "minor"]),
    );
  });

  it("does not let a retained old lease remove the same payload in a later activation", async (t) => {
    const service = selection(...paths);
    const old = provide(service);
    await lumine.packages.deactivatePackage("fast-publish");
    main = (await lumine.packages.activatePackage("fast-publish")).mainModule;
    t.mock.method(main, "publish", async () => {});
    provide(service);
    old.dispose();

    await lumine.commands.dispatch(tree, "fast-publish:git-patch");

    assert.deepEqual(
      globalThis.callArgs(main.publish),
      paths.map((selected) => [selected, "patch"]),
    );
  });

  it("selects exact surviving A-B-A edge order for actual release dispatch", async () => {
    const first = selection(...paths);
    provide(first);
    const middle = provide(selection(__dirname));
    const newest = provide(first);
    await lumine.commands.dispatch(tree, "fast-publish:git-patch");
    assert.deepEqual(
      globalThis.callArgs(main.publish),
      paths.map((selected) => [selected, "patch"]),
    );
    main.publish.mock.resetCalls();

    newest.dispose();
    await lumine.commands.dispatch(tree, "fast-publish:git-patch");
    assert.deepEqual(globalThis.callArgs(main.publish), [[__dirname, "patch"]]);
    main.publish.mock.resetCalls();

    middle.dispose();
    await lumine.commands.dispatch(tree, "fast-publish:git-patch");
    assert.deepEqual(
      globalThis.callArgs(main.publish),
      paths.map((selected) => [selected, "patch"]),
    );
  });
});
