import type { Page, Response } from 'playwright';

export function isAccessRestriction(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /HTTP (?:401|403|429)\b|cf-mitigated|challenge page/i.test(message);
}

/** A bot challenge may itself be served as a successful HTML document. */
export async function assertPageAccessible(page: Page, response: Response | null, label: string) {
  if (!response) throw new Error(`${label}: navigation returned no response`);
  const status = response.status();
  const mitigated = response.headers()['cf-mitigated'];
  const challenge = mitigated || /just a moment|attention required|access denied|verify (?:that )?you are human|captcha|robot check|checking your browser/i.test(await page.title().catch(() => ''));
  if (status >= 400 || challenge) {
    throw new Error(`${label} returned HTTP ${status}${challenge ? ' (challenge page)' : ''}`);
  }
}
