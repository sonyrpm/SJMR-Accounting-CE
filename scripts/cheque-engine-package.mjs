import fs from "node:fs";
import path from "node:path";
// The cheque writer ships as plain files: Windows printing is a PowerShell script that compiles the
// C# source on the PC. There is no separate program to build or to keep in step with the source.
export const ENGINE_FILES = ["cheque-direct.ps1", "ChequeDirectPrinter.cs", "NotoNaskhArabic-Regular.ttf", "template-print.ps1", "TemplatePrinter.cs"];
export function shipChequeEngine(source, destination) {
  for (const name of ENGINE_FILES)
    if (!fs.existsSync(path.join(source, name))) throw new Error(`Cheque printing file missing: ${name}`);
  fs.mkdirSync(destination, { recursive: true });
  for (const name of ENGINE_FILES) fs.copyFileSync(path.join(source, name), path.join(destination, name));
}
