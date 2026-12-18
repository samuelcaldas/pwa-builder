import { zipSync } from "fflate";
import { readZip } from "../../core/archive.js";
import { ValidationError } from "../../core/errors.js";
import type { AndroidPackageOptions } from "./types.js";

export function validateAndroid(files: Record<string, Uint8Array>, options: AndroidPackageOptions): void {
  const entries = Object.entries(files);
  const apk = entries.find(([name]) => /^[^/]+\.apk$/i.test(name));
  const bundle = entries.find(([name]) => /^[^/]+\.aab$/i.test(name));
  if (!apk || !bundle) throw new ValidationError("Missing APK or AAB");
  const app = readZip(apk[1]);
  const aab = readZip(bundle[1]);
  const manifest = Buffer.from(app["AndroidManifest.xml"] ?? []);
  if (!app["classes.dex"]?.length || !manifest.length ||
      !(manifest.includes(options.packageId, "utf16le") || manifest.includes(options.packageId)) ||
      !aab["BundleConfig.pb"]?.length || !aab["base/manifest/AndroidManifest.xml"]?.length ||
      !Buffer.from(aab["base/manifest/AndroidManifest.xml"]).includes(options.packageId)) {
    throw new ValidationError("Invalid Android structure or unexpected package ID");
  }
  if (options.signingMode !== "none") {
    const links = JSON.parse(Buffer.from(files["assetlinks.json"] ?? []).toString());
    if (!Array.isArray(links) || !links.some(link => link.target?.package_name === options.packageId &&
        link.target.sha256_cert_fingerprints?.length)) {
      throw new ValidationError("Missing Android domain association");
    }
  }
  if (options.includeSourceCode !== false) {
    const gradle = Buffer.from(files["source/app/build.gradle"] ?? []).toString();
    if (!gradle.includes(`applicationId '${options.packageId}'`) ||
        !gradle.includes(`hostName: '${options.host}'`) ||
        !files["source/app/src/main/AndroidManifest.xml"]?.length ||
        !files["source/settings.gradle"]?.length ||
        !entries.some(([name]) => name.endsWith("/LauncherActivity.java"))) {
      throw new ValidationError("Missing or inconsistent Android project");
    }
  }
}

export function sourceArchive(files: Record<string, Uint8Array>): Uint8Array {
  const source: Record<string, Uint8Array> = {};
  for (const [name, bytes] of Object.entries(files)) {
    const relative = name.slice("source/".length);
    if (!name.startsWith("source/") || name.endsWith("/")) continue;
    if (/^(build\.gradle|settings\.gradle|gradle\.properties|gradlew(\.bat)?|gradle\/wrapper\/gradle-wrapper\.(jar|properties)|app\/build\.gradle|app\/src\/main\/.+\.(java|xml|png|webp|jpg))$/.test(relative)) {
      source[relative] = bytes;
    }
  }
  if (!source["app/build.gradle"]) throw new ValidationError("Missing Android sources");
  return zipSync(source);
}
