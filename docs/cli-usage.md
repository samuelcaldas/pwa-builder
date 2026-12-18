# CLI & CI/CD Workflows

The SDK includes a command-line interface (`pwabuilder-sdk` / `pwa-sdk`) designed for developer scripts, automated builds, and GitHub Actions CI/CD workflows.

---

## Command Reference

### 1. `audit` - Audit PWA Store Readiness
Runs an audit against a deployed PWA URL and outputs either Markdown or JSON.

```bash
# Human-readable Markdown output (default)
npx pwa-builder-sdk audit https://example.com

# Machine-readable JSON output
npx pwa-builder-sdk audit https://example.com --format json > report.json
```

---

### 2. `assets` - Generate Store Icon Sets
Generates complete store icon packages (Android adaptive/maskable, Windows tile logos, iOS app icons) from a single 512x512 source image.

```bash
npx pwa-builder-sdk assets ./public/icon-512x512.png \
  --platforms android,windows11,ios \
  --out ./public/icons/store
```

---

### 3. `package` - Build Native App Store Bundles
Performs full automated packaging for one or all platforms directly from the live URL.

```bash
# Build for all platforms (Windows MSIX, iOS Xcode, Android TWA)
npx pwa-builder-sdk package https://example.com \
  --platform all \
  --out ./dist/pwa

# Build only Windows MSIX
npx pwa-builder-sdk package https://example.com \
  --platform windows \
  --out ./dist/pwa
```

**Android signing with an existing keystore** (default is a new key, returned only inside the ZIP):

```bash
PWA_KEYSTORE_PASSWORD=... PWA_KEY_PASSWORD=... \
  pnpm cli package https://example.com --platform android --out output/run-1 \
  --keystore ~/keys/app.keystore --key-alias app [--package-id com.example.app]
```

Passwords are accepted only via env (`PWA_KEYSTORE_PASSWORD`; `PWA_KEY_PASSWORD` defaults to it), never as arguments, so they do not leak in `ps` or logs. `--out` must be a fresh directory on every run.

---

## GitHub Actions CI/CD Workflow Example

Create `.github/workflows/build-store-packages.yml`:

```yaml
name: Build PWA Store Packages

on:
  push:
    branches: [main]
  workflow_dispatch:

jobs:
  package:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout Code
        uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 22

      - name: Install Dependencies
        run: npm ci

      - name: Audit PWA Readiness
        run: npx pwa-builder-sdk audit https://example.com

      - name: Generate Store Packages
        run: |
          npx pwa-builder-sdk package https://example.com \
            --platform all \
            --out ./dist/pwa

      - name: Upload Store Artifacts
        uses: actions/upload-artifact@v4
        with:
          name: pwa-store-packages
          path: ./dist/pwa/**/*.zip
```

## Android verification

Run `pnpm cli audit https://www.pwabuilder.com` and then
`pnpm cli package https://www.pwabuilder.com --platform android --out output/run-1`.
Use a fresh directory for each build. The SDK percentage is the rounded ratio of passed checks to all non-skipped checks, multiplied by 100. Warnings count as evaluated. This is a local metric. PWABuilder provides the separate eligibility flag. Browser installability, domain verification, offline navigation and device launch each require their own test.

CloudAPK defaults to API 24 or newer and includes the project. Keep the full response ZIP, signing files and raw source directory private. The separate `android-source.zip` contains Gradle and application sources selected for rebuilding. Run `bash gradlew assembleDebug` after extracting it with a compatible JDK and Android SDK. Serve the right certificate fingerprint in `/.well-known/assetlinks.json` for the distributed APK. For Play App Signing use the distribution certificate.

Run `pnpm test:e2e` with the JDK, unzip, aapt and apksigner on PATH. Live tests call external services and generate real packages. A valid ZIP and structural SDK checks precede saving. The Android live test independently checks signatures and APK metadata. To resume a job through the SDK, keep the object from `onEnqueued` in private storage and pass it to `sdk.packaging.android.resume(job, options)`. A job token permits download of signing material.
