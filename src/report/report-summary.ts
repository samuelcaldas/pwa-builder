import { CapabilitiesCollection } from "../domain/capabilities.js";
import type { PwaAnalysisResult } from "./types.js";

/**
 * High-level scorecard and markdown summary of a PWA analysis.
 */
export class ReportSummary {
  public readonly id: string;
  public readonly url: string;
  public readonly canPackage: boolean;
  public readonly totalCapabilities: number;
  public readonly passedCapabilities: number;
  public readonly failedCapabilities: number;
  public readonly evaluatedCapabilities: number;
  public readonly maskableIcons: number;
  public readonly scorePercentage: number;
  private readonly capabilities: CapabilitiesCollection;

  public constructor(analysis: PwaAnalysisResult) {
    this.id = analysis.id;
    this.url = analysis.url;
    this.canPackage = analysis.status === "Completed" && analysis.canPackage;
    this.capabilities = new CapabilitiesCollection(analysis.capabilities);
    this.totalCapabilities = this.capabilities.all().length;
    this.passedCapabilities = this.capabilities.getPassed().length;
    this.failedCapabilities = this.capabilities.getFailed().length;
    this.evaluatedCapabilities = this.totalCapabilities - this.capabilities.getSkipped().length;
    this.maskableIcons = analysis.webManifest?.manifest?.icons?.filter(
      icon => icon.purpose?.split(/\s+/).includes("maskable")
    ).length ?? 0;
    this.scorePercentage = this.capabilities.getScorePercentage();
  }

  public toMarkdown(): string {
    const lines: string[] = [
      `# PWABuilder Report Card: ${this.url}`,
      "",
      `* **Store Packaging Ready:** ${this.canPackage ? "✅ YES" : "❌ NO"}`,
      `* **SDK score (passed / non-skipped, rounded):** ${this.scorePercentage}%`,
      `* **Passed Checks:** ${this.passedCapabilities} / ${this.evaluatedCapabilities} evaluated`,
      `* **Skipped:** ${this.totalCapabilities - this.evaluatedCapabilities}`,
      `* **Maskable icons:** ${this.maskableIcons || "None detected. Add a maskable launcher icon."}`,
      `* **Failed Checks:** ${this.failedCapabilities}`,
      "",
      "## Missing or Incomplete Checks",
      ...this.buildFailedChecksList(),
      "",
      "## All checks",
      ...this.capabilities.all().map(c => `* [${c.status}] ${c.id} (${c.level})`),
      "",
      "Browser installation, Android build, domain association and device launch require separate verification."
    ];
    return lines.join("\n");
  }

  private buildFailedChecksList(): string[] {
    const failed = this.capabilities.all().filter(c => c.status === "Failed" || c.status === "Warning");
    if (failed.length === 0) {
      return ["* No failures reported."];
    }
    return failed.map(c => `* **[${c.level}] ${c.id}:** ${c.todoAction || c.description}`);
  }
}
