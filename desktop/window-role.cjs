"use strict";

/** Desktop window identity. It is not a permission and it is not a session flag. */
const CHILD_ARG = "--sjmr-child-window";
const MAIN_ARG = "--sjmr-main-window";

function windowRoleFromArgv(argv) {
  const args = Array.isArray(argv) ? argv : [];
  if (args.includes(CHILD_ARG)) return "child";
  if (args.includes(MAIN_ARG)) return "main";
  return "browser";
}

function webPreferenceArgs({ client = false, role = "main" } = {}) {
  const extra = [];
  if (client) extra.push("--sjmr-client");
  if (role === "child") extra.push(CHILD_ARG);
  else if (role === "main") extra.push(MAIN_ARG);
  return extra;
}

/**
 * Child windows close immediately and do not close anything else.
 * The main window asks first. Children are destroyed only after Yes.
 * Neither decision saves or posts.
 */
function closeDecision(role, confirmed) {
  if (role === "child") return { prevent: false, destroyChildren: false };
  if (role !== "main") return { prevent: false, destroyChildren: false };
  if (confirmed) return { prevent: false, destroyChildren: true };
  return { prevent: true, destroyChildren: false };
}

module.exports = {
  CHILD_ARG,
  MAIN_ARG,
  windowRoleFromArgv,
  webPreferenceArgs,
  closeDecision,
};
