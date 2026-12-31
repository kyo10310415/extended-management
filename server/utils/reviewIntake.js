// Switching intake must not disable authenticated history or reopen direct edits.
export function portalIntake(env = process.env) {
  return env.TUTOR_PORTAL_ENABLED === 'true' && env.TUTOR_PORTAL_FORM_MODE !== 'true';
}
