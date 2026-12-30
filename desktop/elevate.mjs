// Review M1: build the PowerShell line that starts node.exe elevated (UAC) without letting a character in a folder name change the
// command. The whole argument list is ONE single-quoted PowerShell string (every ' doubled), and every value is quoted for
// CreateProcess ("...", trailing backslashes doubled). A value with a double quote, a line break or a NUL is refused.
import path from "node:path";

/** PowerShell single-quoted string literal. */
export const psq = (s) => `'${String(s).replace(/'/g, "''")}'`;

/** One argument for the Windows command line. */
export function winArg(v) {
  const s = String(v);
  if (/["\r\n\0]/.test(s)) throw new Error("A folder or file name contains a character that cannot be used here.");
  return `"${s.replace(/(\\+)$/, "$1$1")}"`;
}

/**
 * @param {string} installDir folder holding node.exe and native-cluster-cli.mjs
 * @param {string} command CLI command word, e.g. "convert" (letters and dashes only)
 * @param {Record<string,string>} flags flag name (letters and dashes only) -> value; every value is quoted
 * @param {{ userArg?: boolean }} opts userArg adds `--user DOMAIN\NAME` of the signed-in Windows user, read by PowerShell itself
 */
export function elevatedNodeCommand(installDir, command, flags, { userArg = false } = {}) {
  if (!/^[a-z][a-z-]*$/.test(command)) throw new Error("Unknown command.");
  const node = path.join(installDir, "node.exe");
  const cli = path.join(installDir, "native-cluster-cli.mjs");
  const parts = [winArg(cli), command];
  for (const [k, v] of Object.entries(flags)) {
    if (!/^[a-z][a-z-]*$/.test(k)) throw new Error("Unknown option.");
    parts.push(`--${k}`, winArg(v));
  }
  const text = parts.join(" ");
  const list = userArg ? `${psq(`${text} --user "`)} + $env:USERDOMAIN + '\\' + $env:USERNAME + '"'` : psq(text);
  return `$p = Start-Process -FilePath ${psq(node)} -ArgumentList (${list}) -Verb RunAs -Wait -PassThru -WindowStyle Hidden; exit $p.ExitCode`;
}
