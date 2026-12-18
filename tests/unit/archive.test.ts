import { expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { PackageArchive } from "../../src/packaging/types.js";

it("rejects a damaged payload even when the ZIP directory is intact", () => {
  const data = zipSync({ "a.txt": strToU8("content") }, { level: 0 });
  data[35] = 0;
  expect(() => new PackageArchive(data)).toThrow(/checksum/);
});

it.each(["../escape", "/absolute", "x\\..\\file", "c:/file"])("rejects unsafe entry %s", name => {
  expect(() => new PackageArchive(zipSync({ [name]: strToU8("x") }))).toThrow(/Unsafe/);
});
