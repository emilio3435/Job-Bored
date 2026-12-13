/**
 * What counts as the workflow API's answer in the journey (Sol W4-S1). A 200
 * alone is not enough: RC-6 waits for a 200 whose body is the roles list the
 * page reads (`{ roles: [...] }`, server/workflow-api.mjs), so an empty or
 * error body served with 200 cannot pass for a live service.
 */

/**
 * @param {{ status: number, body: any }} answer one /api/workflow/roles response
 */
export function isRolesAnswer(answer) {
  return Boolean(answer && answer.status === 200 && answer.body && Array.isArray(answer.body.roles));
}

/**
 * How RC-6 names what it saw when no answer qualified.
 * @param {Array<{ status: number, body: any }>} answers
 */
export function describeAnswers(answers) {
  if (!answers.length) return "nothing";
  return answers.map((a) => (a.status === 200 && !isRolesAnswer(a) ? "200 without a roles list" : String(a.status))).join(", ");
}
