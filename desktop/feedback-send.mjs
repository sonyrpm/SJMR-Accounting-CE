// Community Edition: feedback goes through the project's issue page, not a feedback server.
const OFF = "Feedback sending is part of the paid edition. Report problems on the project's issue page.";
export function checkFeedbackBody() { return { error: OFF }; }
export function createFeedbackSender() {
  return async function send() {
    return { ok: false, error: OFF };
  };
}
