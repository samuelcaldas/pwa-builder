import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { executeCliCommand } from "../../bin/cli-core.js";
import { AppUrl } from "../../src/domain/app-url.js";
import { PwaBuilderSDK } from "../../src/client.js";

it("downloads a signed Android app and corresponding Gradle project through the CLI", async () => {
  const out = await mkdtemp("tmp/android-");
  const url = "https://www.pwabuilder.com";
  await executeCliCommand({ command: "package", platform: "android", url, out });
  const dir = path.join(out, "android");
  const files = await readdir(dir);
  const apk = path.join(dir, files.find(name => name.endsWith(".apk"))!);
  const bundle = path.join(dir, files.find(name => name.endsWith(".aab"))!);
  for (const file of [apk, bundle, path.join(dir, "android-package.zip"), path.join(dir, "android-source.zip")]) {
    execFileSync("unzip", ["-tq", file]);
  }
  const info = execFileSync("aapt", ["dump", "badging", apk], { encoding: "utf8" });
  expect(info).toContain("package: name='com.pwabuilder.www.twa' versionCode='1'");
  const signature = execFileSync("apksigner", ["verify", "--print-certs", apk], { encoding: "utf8" });
  const links = JSON.parse(await readFile(path.join(dir, "assetlinks.json"), "utf8"));
  expect(signature).toContain(links[0].target.sha256_cert_fingerprints[0].replaceAll(":", "").toLowerCase());
  expect(execFileSync("jarsigner", ["-verify", bundle], { encoding: "utf8" })).toContain("jar verified");
  const sources = execFileSync("unzip", ["-Z1", path.join(dir, "android-source.zip")], { encoding: "utf8" });
  expect(sources).toContain("app/src/main/AndroidManifest.xml");
  expect(sources).not.toMatch(/keystore|signing-key|\.jks/);
  console.log("Verified Android artifacts", dir);
}, 540000);

it("diagnoses a real site without a manifest", async () => {
  const report = await new PwaBuilderSDK().report.analyze("https://example.com");
  expect(report.canPackage).toBe(false);
  expect(report.capabilities.find(c => c.id === "HasManifest")?.status).toBe("Failed");
}, 90000);

it.each(["file:///etc/passwd", "http://[::1]", "https://localhost", "http://2130706433",
  "http://169.254.169.254", "https://user:pass@example.com"])("rejects unsafe URL %s", url => {
  expect(() => new AppUrl(url)).toThrow();
});
