import { sourceArchive } from "../src/packaging/android/artifacts.js";
import { parseArgs } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import { PwaBuilderSDK } from "../src/client.js";
import type { IHttpClient } from "../src/core/types.js";
import type { AndroidPackageOptions } from "../src/packaging/android/types.js";
import type { StorePlatform } from "../src/images/types.js";
import { ValidationError } from "../src/core/errors.js";

export interface CliParsedOptions {
  readonly command: "audit" | "assets" | "package" | "help";
  readonly url?: string;
  readonly image?: string;
  readonly platform?: "android" | "windows" | "ios" | "all";
  readonly platforms?: readonly StorePlatform[];
  readonly out?: string;
  readonly format?: "markdown" | "json";
  readonly keystore?: string;
  readonly keyAlias?: string;
  readonly packageId?: string;
}

export function parseCliArgs(argv: string[]): CliParsedOptions {
  const command = (argv[0] ?? "help") as CliParsedOptions["command"];
  const rest = argv.slice(1);

  const { values, positionals } = parseArgs({
    args: rest,
    options: {
      url: { type: "string" },
      image: { type: "string" },
      platform: { type: "string", default: "all" },
      platforms: { type: "string", default: "android,windows11,ios" },
      out: { type: "string", default: "./dist/pwa" },
      format: { type: "string", default: "markdown" },
      keystore: { type: "string" },
      "key-alias": { type: "string" },
      "package-id": { type: "string" }
    },
    allowPositionals: true
  });

  const targetUrl = values.url ?? (command === "audit" || command === "package" ? positionals[0] : undefined);
  const targetImage = values.image ?? (command === "assets" ? positionals[0] : undefined);
  const platformList = (values.platforms || "android,windows11,ios")
    .split(",")
    .map(p => p.trim()) as StorePlatform[];

  return {
    command,
    url: targetUrl,
    image: targetImage,
    platform: values.platform as CliParsedOptions["platform"],
    platforms: platformList,
    out: values.out,
    format: values.format as "markdown" | "json",
    keystore: values.keystore,
    keyAlias: values["key-alias"],
    packageId: values["package-id"]
  };
}

/**
 * Builds Android overrides (existing keystore + package id) from CLI flags.
 * Passwords are read only from env (PWA_KEYSTORE_PASSWORD, PWA_KEY_PASSWORD)
 * so they never appear in process listings. Returns undefined without flags.
 */
export async function buildAndroidOverrides(
  options: CliParsedOptions,
  env: NodeJS.ProcessEnv = process.env
): Promise<Partial<AndroidPackageOptions> | undefined> {
  const packageId = options.packageId ? { packageId: options.packageId } : {};
  if (!options.keystore) {
    return options.packageId ? packageId : undefined;
  }
  const storePassword = env.PWA_KEYSTORE_PASSWORD;
  const keyPassword = env.PWA_KEY_PASSWORD ?? storePassword;
  if (!options.keyAlias || !storePassword || !keyPassword) {
    throw new ValidationError("--keystore requires --key-alias and env PWA_KEYSTORE_PASSWORD (PWA_KEY_PASSWORD optional).", "keystore");
  }
  const file = (await fs.readFile(options.keystore)).toString("base64");
  return { ...packageId, signingMode: "existing", signing: { file, alias: options.keyAlias, storePassword, keyPassword } };
}

export async function executeCliCommand(options: CliParsedOptions, httpClient?: IHttpClient): Promise<string> {
  const sdk = new PwaBuilderSDK({ httpClient });

  if (options.command === "audit") {
    return handleAuditCommand(sdk, options);
  }
  if (options.command === "assets") {
    return handleAssetsCommand(sdk, options);
  }
  if (options.command === "package") {
    return handlePackageCommand(sdk, options);
  }
  return getHelpText();
}

async function handleAuditCommand(sdk: PwaBuilderSDK, options: CliParsedOptions): Promise<string> {
  if (!options.url) {
    throw new ValidationError("The 'audit' command requires a URL parameter.", "url");
  }
  const result = await sdk.report.analyze(options.url);
  if (options.format === "json") {
    return JSON.stringify({ ...result, scorePercentage: sdk.report.summarize(result).scorePercentage }, null, 2);
  }
  const summary = sdk.report.summarize(result);
  return summary.toMarkdown();
}

async function handleAssetsCommand(sdk: PwaBuilderSDK, options: CliParsedOptions): Promise<string> {
  if (!options.image) {
    throw new ValidationError("The 'assets' command requires an image path or URL.", "image");
  }
  const imageBuffer = await fs.readFile(options.image);
  const archive = await sdk.images.generate({
    baseImage: imageBuffer,
    platforms: options.platforms ?? ["android", "windows11", "ios"]
  });
  const outputDir = path.resolve(options.out ?? "./dist/pwa/assets");
  await archive.extractTo(outputDir);
  return `Successfully generated store assets and extracted to: ${outputDir}`;
}

async function handlePackageCommand(sdk: PwaBuilderSDK, options: CliParsedOptions): Promise<string> {
  if (!options.url) {
    throw new ValidationError("The 'package' command requires a target PWA URL.", "url");
  }

  const baseOut = path.resolve(options.out ?? "./dist/pwa");
  const platform = options.platform ?? "all";
  if (!["android", "windows", "ios", "all"].includes(platform)) {
    throw new ValidationError("Unknown package platform");
  }
  const androidDir = path.join(baseOut, "android");
  if (platform === "android" || platform === "all") {
    const existing = await fs.lstat(androidDir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (existing) throw new ValidationError("Android output already exists. Choose a fresh --out directory.");
  }
  const report = await sdk.report.analyze(options.url, {
    onProgress: (attempt, status) => console.error(JSON.stringify({ stage: "analysis", attempt, status }))
  });
  const messages: string[] = [];

  if (platform === "windows" || platform === "all") {
    const winArchive = await sdk.packaging.windows.buildFromAnalysis(report);
    const winPath = path.join(baseOut, "windows", "windows-package.zip");
    await winArchive.saveTo(winPath);
    messages.push(`Windows MSIX saved: ${winPath}`);
  }
  if (platform === "ios" || platform === "all") {
    const iosArchive = await sdk.packaging.ios.buildFromAnalysis(report);
    const iosPath = path.join(baseOut, "ios", "ios-xcode-package.zip");
    await iosArchive.saveTo(iosPath);
    messages.push(`iOS Xcode project saved: ${iosPath}`);
  }
  if (platform === "android" || platform === "all") {
    const overrides = await buildAndroidOverrides(options);
    const androidArchive = await sdk.packaging.android.buildFromAnalysis(report, overrides, {
      onProgress: (attempt, status) => console.error(JSON.stringify({ stage: "android", attempt, status }))
    });
    await fs.mkdir(baseOut, { recursive: true });
    const staging = await fs.mkdtemp(path.join(baseOut, ".android-"));
    try {
      await androidArchive.saveTo(path.join(staging, "android-package.zip"));
      const source = sourceArchive(androidArchive.getUnzipped());
      await fs.writeFile(path.join(staging, "android-source.zip"), source, { flag: "wx", mode: 0o600 });
      await androidArchive.extractTo(staging);
      await fs.rename(staging, androidDir);
    } catch (error) {
      await fs.rm(staging, { recursive: true, force: true });
      throw error;
    }
    messages.push(`Android sources: ${path.join(androidDir, "android-source.zip")}`);
    for (const name of androidArchive.getFileNames()) {
      if (/^[^/]+\.(apk|aab)$|^assetlinks\.json$/i.test(name)) {
        messages.push(`Android artifact: ${path.join(androidDir, name)}`);
      }
    }
    messages.push("Keep the full package ZIP and raw project private. They contain signing keys.");
  }

  return messages.join("\n");
}

function getHelpText(): string {
  return [
    "PWABuilder SDK CLI",
    "",
    "Usage:",
    "  pwabuilder-sdk audit <url> [--format markdown|json]",
    "  pwabuilder-sdk assets <imagePath> [--platforms android,windows11,ios] [--out <dir>]",
    "  pwabuilder-sdk package <url> [--platform android|windows|ios|all] [--out <dir>]",
    "    Android signing: [--keystore <file> --key-alias <alias>] + env PWA_KEYSTORE_PASSWORD, PWA_KEY_PASSWORD; [--package-id <id>]",
    ""
  ].join("\n");
}
