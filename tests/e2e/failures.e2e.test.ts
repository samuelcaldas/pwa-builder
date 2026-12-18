import { createServer } from "node:http";
import { once } from "node:events";
import { it, expect } from "vitest";
import { PwaBuilderSDK } from "../../src/client.js";
import { PackageArchive } from "../../src/packaging/types.js";
import { validateManifestJson } from "../../src/report/report-client.js";

it("rejects malformed JSON served over HTTP and recovers on the next manifest", async () => {
  const site = createServer((req, res) => {
    res.setHeader("Content-Type", "application/manifest+json");
    res.end(req.url === "/broken" ? '{"name":' : '{"name":"Recovered"}');
  });
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  try {
    const address = site.address();
    if (!address || typeof address === "string") throw new Error("Missing HTTP address");
    const base = `http://127.0.0.1:${address.port}`;
    const broken = await (await fetch(base + "/broken")).text();
    expect(() => validateManifestJson(broken)).toThrow(/Invalid Web App Manifest/);
    validateManifestJson(await (await fetch(base + "/valid")).text());
  } finally {
    site.close();
  }
});

it("reports DNS failure on an unreachable target", async () => {
  await expect(new PwaBuilderSDK().report.analyze("https://pwabuilder-test.invalid"))
    .rejects.toThrow(/unreachable|resolution|status 4/i);
}, 90000);

it("rejects a real HTML download and fails when the build service is unreachable", async () => {
  const sdk = new PwaBuilderSDK({ cloudApkUrl: "https://cloudapk-test.invalid" });
  const target = "https://www.pwabuilder.com";
  const html = await (await fetch(target)).arrayBuffer();
  expect(() => new PackageArchive(html)).toThrow(/non-ZIP/);
  const report = await sdk.report.analyze(target);
  expect(report.canPackage).toBe(true);
  await expect(sdk.packaging.android.buildFromAnalysis(report)).rejects.toThrow(/fetch failed|ENOTFOUND/);
}, 100000);
