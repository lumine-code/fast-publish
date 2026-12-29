const { describe, beforeEach, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");
const exec = promisify(execFile);

describe("fast-publish", () => {
  let workspaceElement, mainModule;

  beforeEach(async () => {
    workspaceElement = lumine.views.getView(lumine.workspace);
    globalThis.attachToDOM(workspaceElement);
    ({ mainModule } = await lumine.packages.activatePackage("fast-publish"));
  });

  it("registers its commands", () => {
    const workspaceCommands = lumine.commands
      .findCommands({ target: workspaceElement })
      .map((command) => command.name);
    assert.ok(workspaceCommands.includes("fast-publish:stop"));

    const treeView = document.createElement("div");
    treeView.classList.add("tree-view");
    workspaceElement.appendChild(treeView);
    const treeViewCommands = lumine.commands
      .findCommands({ target: treeView })
      .map((command) => command.name);
    for (const mode of ["major", "minor", "patch"]) {
      assert.ok(treeViewCommands.includes(`fast-publish:git-${mode}`));
      assert.ok(treeViewCommands.includes(`fast-publish:git-${mode}-if`));
    }
  });

  describe("increaseVersionNumber", () => {
    it("bumps the major version and resets minor and patch", () => {
      assert.equal(mainModule.increaseVersionNumber("1.2.3", "major"), "2.0.0");
    });

    it("bumps the minor version and resets patch", () => {
      assert.equal(mainModule.increaseVersionNumber("1.2.3", "minor"), "1.3.0");
    });

    it("bumps the patch version", () => {
      assert.equal(mainModule.increaseVersionNumber("1.2.3", "patch"), "1.2.4");
    });

    // A published version is always plain major.minor.patch, so anything
    // carrying a suffix is a mistake rather than something to interpret.
    it("refuses a version that is not plain major.minor.patch", () => {
      assert.throws(() => mainModule.increaseVersionNumber("1.2.3-dev", "patch"));
      assert.throws(() => mainModule.increaseVersionNumber("1.2", "patch"));
      assert.throws(() => mainModule.increaseVersionNumber("1.2.3", "sideways"));
    });
  });

  describe("the consumed tree-view service", () => {
    const projectPath = path.resolve(__dirname, "../..");
    const command = "fast-publish:git-patch";
    const projectDirectory = { path: projectPath, kind: "directory" };
    const specDirectory = { path: __dirname, kind: "directory" };
    let disposable, treeView, target, clickedEntry, entries;

    beforeEach((testContext) => {
      entries = [];
      clickedEntry = null;
      treeView = document.createElement("div");
      treeView.classList.add("tree-view");
      target = document.createElement("span");
      treeView.appendChild(target);
      workspaceElement.appendChild(treeView);
      disposable = mainModule.consumeTreeViewSelection({
        getEntryForTarget: (element) => (element === target ? clickedEntry : null),
        getSelectionSnapshot: () => ({ entries }),
      });
      testContext.mock.method(mainModule, "publish", async () => {});
    });

    afterEach(() => {
      disposable.dispose();
      treeView.remove();
    });

    it("publishes selected directories in snapshot order, skipping files", async () => {
      entries = [specDirectory, { path: __filename, kind: "file" }, projectDirectory];

      await lumine.commands.dispatch(treeView, command);

      assert.deepEqual(globalThis.callArgs(mainModule.publish), [
        [__dirname, "patch"],
        [projectPath, "patch"],
      ]);
    });

    it("publishes the clicked directory when it is outside the selection", async () => {
      entries = [projectDirectory];
      clickedEntry = specDirectory;

      assert.equal(lumine.commands.canDispatch(target, command), true);
      await lumine.commands.dispatch(target, command);

      assert.deepEqual(globalThis.callArgs(mainModule.publish), [[__dirname, "patch"]]);
    });

    it("skips a directory entry whose path is now a file", async () => {
      clickedEntry = { path: __filename, kind: "directory" };

      assert.equal(lumine.commands.canDispatch(target, command), true);
      await lumine.commands.dispatch(target, command);

      assert.equal(mainModule.publish.mock.callCount(), 0);
    });

    it("keeps the selected batch when a selected directory is clicked", async () => {
      entries = [projectDirectory, specDirectory];
      clickedEntry = specDirectory;
      let finishFirst;
      const firstRelease = new Promise((resolve) => (finishFirst = resolve));
      const releases = [firstRelease, Promise.resolve()];
      mainModule.publish.mock.mockImplementation(() => releases.shift());

      const running = lumine.commands.dispatch(target, command);
      assert.deepEqual(globalThis.callArgs(mainModule.publish), [[projectPath, "patch"]]);
      entries = [];
      disposable.dispose();
      finishFirst();
      await running;

      assert.deepEqual(globalThis.callArgs(mainModule.publish), [
        [projectPath, "patch"],
        [__dirname, "patch"],
      ]);
    });

    for (const entry of [
      { path: __filename, kind: "file" },
      { path: null, kind: "synthetic-root" },
    ]) {
      it(`disables release for a clicked ${entry.kind} even with a directory selected`, () => {
        entries = [projectDirectory];
        clickedEntry = entry;

        assert.equal(lumine.commands.canDispatch(target, command), false);
        assert.equal(lumine.commands.dispatch(target, command), null);
        assert.equal(mainModule.publish.mock.callCount(), 0);
      });
    }

    it("disables a directory-shaped row when the selection service is unavailable", (testContext) => {
      disposable.dispose();
      target.className = "entry directory";
      target.getPath = testContext.mock.fn(() => __dirname);

      assert.equal(lumine.commands.canDispatch(target, command), false);
      assert.equal(lumine.commands.dispatch(target, command), null);
      assert.equal(target.getPath.mock.callCount(), 0);
      assert.equal(mainModule.publish.mock.callCount(), 0);
    });

    it("disables release when the provider can only identify the selection", () => {
      disposable.dispose();
      disposable = mainModule.consumeTreeViewSelection({
        getSelectionSnapshot: () => ({ entries: [projectDirectory] }),
      });

      assert.equal(lumine.commands.canDispatch(target, command), false);
      assert.equal(lumine.commands.dispatch(target, command), null);
      assert.equal(mainModule.publish.mock.callCount(), 0);
    });
  });

  describe("publish", () => {
    let tempDir;
    let operations, runWorkflow;

    const manifest = () => JSON.parse(fs.readFileSync(path.join(tempDir, "package.json"), "utf8"));

    beforeEach((testContext) => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "fast-publish-spec-"));
      fs.writeFileSync(
        path.join(tempDir, "package.json"),
        `${JSON.stringify({ name: "sample", version: "1.2.3" }, null, 2)}\n`,
      );
      testContext.mock.method(mainModule, "gitPrepare", () => {});
      operations = {};
      runWorkflow = testContext.mock.fn(async (name, callback) => callback(operations));
      const repository = {
        getWorkingDirectory: () => tempDir,
        getOperations: () => ({ runWorkflow }),
      };
      testContext.mock.method(lumine.repositories, "resolveForPath", async () => repository);
      // The guards run real git; the repository they would inspect is not what
      // these specs are about, so answer "nothing blocking" unless a spec says
      // otherwise.
      testContext.mock.method(mainModule, "blockingReason", async () => null);
    });

    afterEach(() => {
      // Retries because Windows keeps a directory non-empty until the last handle on a
      // child closes, and `force` swallows only ENOENT.
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    });

    it("bumps package.json and hands off to gitPrepare", async () => {
      await mainModule.publish(tempDir, "minor");

      assert.equal(manifest().version, "1.3.0");
      globalThis.assertCalledWith(mainModule.gitPrepare, operations, tempDir, "1.3.0");
      const workflow = runWorkflow.mock.calls.at(-1).arguments;
      assert.equal(workflow[0], "release");
      assert.equal(typeof workflow[1], "function");
      assert.deepEqual(workflow[2], { refresh: "both" });
    });

    it("links each publication result to just its own version change", async () => {
      const offset = lumine.notifications.getNotifications().length;
      await mainModule.publish(tempDir, "patch");
      mainModule.gitPrepare.mock.mockImplementation(() => {
        throw new Error("Push failed");
      });
      await mainModule.publish(tempDir, "patch");
      const [first, success, second, failure] = lumine.notifications
        .getNotifications()
        .slice(offset)
        .filter((notice) => notice.getMessage().startsWith("Fast Publish:"));
      assert.equal(success.getType(), "success");
      assert.equal(failure.getType(), "error");
      failure.dismiss();
      assert.equal(second.isDismissed(), true);
      assert.equal(first.isDismissed(), false);
      assert.equal(success.isDismissed(), false);
      success.dismiss();
      assert.equal(first.isDismissed(), true);
    });

    // Every manifest in the fleet ends with a newline. Writing one without it
    // makes the released commit fail its own format check, so the tag would
    // point at a commit whose CI is red.
    it("keeps the trailing newline on the manifest it rewrites", async () => {
      await mainModule.publish(tempDir, "patch");
      assert.equal(
        fs.readFileSync(path.join(tempDir, "package.json"), "utf8").endsWith("}\n"),
        true,
      );
    });

    it("carries the new version into the lockfile", async () => {
      const lockPath = path.join(tempDir, "package-lock.json");
      fs.writeFileSync(
        lockPath,
        `${JSON.stringify({ name: "sample", version: "1.2.3", packages: { "": { version: "1.2.3" } } }, null, 2)}\n`,
      );

      await mainModule.publish(tempDir, "major");

      const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
      assert.equal(lock.version, "2.0.0");
      assert.equal(lock.packages[""].version, "2.0.0");
    });

    it("leaves the manifest untouched when something blocks the release", async () => {
      mainModule.blockingReason.mock.mockImplementation(
        async () => "the working tree has uncommitted changes",
      );

      await mainModule.publish(tempDir, "minor");

      assert.equal(manifest().version, "1.2.3");
      assert.equal(mainModule.gitPrepare.mock.callCount(), 0);
    });

    it("skips -if modes when nothing changed since the last tag", async (testContext) => {
      testContext.mock.method(mainModule, "hasChangesSinceLastTag", async () => false);
      await mainModule.publish(tempDir, "patch-if");

      assert.equal(manifest().version, "1.2.3");
      assert.equal(mainModule.gitPrepare.mock.callCount(), 0);
    });

    it("publishes -if modes when changes exist since the last tag", async (testContext) => {
      testContext.mock.method(mainModule, "hasChangesSinceLastTag", async () => true);
      await mainModule.publish(tempDir, "patch-if");

      assert.equal(manifest().version, "1.2.4");
      globalThis.assertCalledWith(mainModule.gitPrepare, operations, tempDir, "1.2.4");
    });
  });

  describe("checked Git probes", () => {
    function gitProbes(testContext, ...results) {
      const responses = results.map((result) =>
        Promise.resolve({ stdout: "", stderr: "", ...result }),
      );
      return {
        executeGit: testContext.mock.fn(() => responses.shift()),
      };
    }

    it("treats only an absent tag result as a free release tag", async (testContext) => {
      const first = [{ exitCode: 0 }, { exitCode: 0, stdout: "master\n" }];
      assert.equal(
        await mainModule.blockingReason(
          gitProbes(testContext, ...first, { exitCode: 1 }),
          "v1.2.3",
        ),
        null,
      );
      await assert.rejects(
        mainModule.blockingReason(
          gitProbes(testContext, ...first, { exitCode: 128, stderr: "invalid repository" }),
          "v1.2.3",
        ),
        (error) => error instanceof Error && error.message === "invalid repository",
      );
    });

    it("propagates a failed revision count instead of reporting no unreleased changes", async (testContext) => {
      const executor = gitProbes(
        testContext,
        { exitCode: 0, stdout: "v1.2.3\n" },
        { exitCode: 128, stderr: "unable to read revision history" },
      );
      await assert.rejects(
        mainModule.hasChangesSinceLastTag(executor),
        (error) => error instanceof Error && error.message === "unable to read revision history",
      );
    });
  });

  describe("fast-publish:stop", () => {
    it("stops the batch loop after the current item", async (testContext) => {
      let resolveFirst;
      const firstStarted = new Promise((resolve) => {
        resolveFirst = resolve;
      });
      testContext.mock.method(mainModule, "publish", async () => {
        resolveFirst();
        lumine.commands.dispatch(workspaceElement, "fast-publish:stop");
      });
      const selection = mainModule.consumeTreeViewSelection({
        getEntryForTarget: () => null,
        getSelectionSnapshot: () => ({
          entries: [__dirname, path.resolve(__dirname, "../..")].map((path) => ({
            path,
            kind: "directory",
          })),
        }),
      });

      const treeView = document.createElement("div");
      treeView.classList.add("tree-view");
      workspaceElement.appendChild(treeView);
      lumine.commands.dispatch(treeView, "fast-publish:git-patch");

      await firstStarted;
      await new Promise((resolve) => requestAnimationFrame(resolve));
      assert.equal(mainModule.publish.mock.callCount(), 1);
      const [requested, stopped] = lumine.notifications
        .getNotifications()
        .filter((notice) => notice.getMessage().startsWith("Fast Publish:"))
        .slice(-2);
      assert.equal(stopped.getMessage(), "Fast Publish: loop stopped");
      stopped.dismiss();
      assert.equal(requested.isDismissed(), true);
      selection.dispose();
    });
  });

  it("serializes complete releases and pushes their matching commits and annotated tags", async (testContext) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "fast-publish-workflow-"));
    const workingDirectory = path.join(directory, "package");
    const remoteDirectory = path.join(directory, "remote.git");
    const git = async (args, cwd = workingDirectory) =>
      (await exec(lumine.config.get("git.path") || "git", args, { cwd })).stdout.trim();
    fs.mkdirSync(workingDirectory);
    try {
      await git(["init", "--bare", remoteDirectory], directory);
      await git(["init", "--initial-branch=master"]);
      await git(["config", "user.name", "Test Author"]);
      await git(["config", "user.email", "test@example.test"]);
      await git(["config", "commit.gpgSign", "false"]);
      await git(["config", "tag.gpgSign", "false"]);
      fs.writeFileSync(
        path.join(workingDirectory, "package.json"),
        '{"name":"sample","version":"1.2.3"}\n',
      );
      await git(["add", "package.json"]);
      await git(["commit", "-m", "Create a test package"]);
      await git(["remote", "add", "origin", remoteDirectory]);
      await git(["push", "--set-upstream", "origin", "master"]);
      const errors = testContext.mock.method(lumine.notifications, "addError", () => {});
      const warnings = testContext.mock.method(lumine.notifications, "addWarning", () => {});

      await Promise.all([
        mainModule.publish(workingDirectory, "patch"),
        mainModule.publish(workingDirectory, "minor"),
      ]);

      assert.equal(errors.mock.callCount(), 0);
      assert.equal(warnings.mock.callCount(), 0);
      const tags = (await git(["tag", "--list", "v*"])).split("\n");
      assert.equal(tags.length, 2);
      const taggedVersions = await Promise.all(
        tags.map(async (tag) => {
          assert.equal(await git(["cat-file", "-t", tag]), "tag");
          return JSON.parse(await git(["show", `${tag}:package.json`])).version;
        }),
      );
      // Discovery can finish in either order; both releases must read the
      // manifest after the previous release, rather than overwrite the same version.
      assert.ok(["1.2.4,1.3.0", "1.3.0,1.3.1"].includes(taggedVersions.join(",")));
      assert.equal(
        JSON.parse(fs.readFileSync(path.join(workingDirectory, "package.json"), "utf8")).version,
        taggedVersions.at(-1),
      );
      assert.equal(
        await git(["rev-parse", "HEAD"]),
        await git(["rev-parse", "refs/heads/master"], remoteDirectory),
      );
      assert.equal(await git(["status", "--porcelain"]), "");
    } finally {
      const repository = lumine.repositories.getForPath(workingDirectory);
      repository?.destroy();
      await lumine.fileWatchClient.settlePendingTeardown();
      // Git makes object files read-only; clear that bit before Windows cleanup.
      for (const relativePath of fs.readdirSync(directory, { recursive: true })) {
        fs.chmodSync(path.join(directory, relativePath), 0o700);
      }
      fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
});
