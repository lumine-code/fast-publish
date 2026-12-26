const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

describe("Fast Publish version integer preservation", () => {
  let main;
  beforeEach(async () => {
    main = (await lumine.packages.activatePackage("fast-publish")).mainModule;
  });

  it("increments plain decimal components without Number precision loss", () => {
    assert.equal(
      main.increaseVersionNumber("1.2.9007199254740992", "patch"),
      "1.2.9007199254740993",
    );
    assert.equal(
      main.increaseVersionNumber("9007199254740992.2.3", "major"),
      "9007199254740993.0.0",
    );
    assert.equal(
      main.increaseVersionNumber("1." + "9".repeat(309) + ".3", "minor"),
      "1.1" + "0".repeat(309) + ".0",
    );
  });

  it("writes the exact bumped string through a real manifest release workflow", async (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "fast-version-control-"));
    const manifestPath = path.join(directory, "package.json");
    fs.writeFileSync(manifestPath, '{"name":"sample","version":"1.2.9007199254740992"}\n');
    // Replace every Git/remote boundary before starting; only this owned fixture is written.
    const operations = {};
    const repository = {
      getWorkingDirectory: () => directory,
      getOperations: () => ({ runWorkflow: async (_name, callback) => callback(operations) }),
    };
    t.mock.method(lumine.repositories, "resolveForPath", async () => repository);
    t.mock.method(main, "blockingReason", async () => null);
    t.mock.method(main, "gitPrepare", async () => {});
    try {
      await main.publish(directory, "patch");
      assert.equal(
        JSON.parse(fs.readFileSync(manifestPath, "utf8")).version,
        "1.2.9007199254740993",
      );
      assert.ok(
        main.gitPrepare.mock.calls.some((call) =>
          isDeepStrictEqual(call.arguments, [operations, directory, "1.2.9007199254740993"]),
        ),
      );
    } finally {
      fs.unlinkSync(manifestPath);
      fs.rmdirSync(directory);
    }
  });
});
