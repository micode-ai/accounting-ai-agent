import { cryptoService } from '../crypto.instance';

/**
 * What the connection asks for. A manual (developer) client is not restricted by AI Budget, so a new scope here
 * needs no change to the app registration, only a reconnect of each existing connection (see `missingAiBudgetScopes`).
 */
export const AI_BUDGET_SCOPE_LIST = [
  'expenses:read', 'expenses:write', 'categories:read', 'receipts:read',
  'incomes:read', 'incomes:write', 'debts:read', 'shopping:read', 'shopping:write', 'goals:read',
] as const;
export type AiBudgetScope = (typeof AI_BUDGET_SCOPE_LIST)[number];
export const AI_BUDGET_SCOPES = AI_BUDGET_SCOPE_LIST.join(' ');

/**
 * The requested scopes a stored grant does not carry (a connection made before they were added). An empty or
 * unknown `granted` (an old row without the token's `scope`) is treated as the original four.
 */
export function missingAiBudgetScopes(granted: string | null | undefined): AiBudgetScope[] {
  const have = new Set((granted ?? '').split(/\s+/).filter(Boolean));
  if (have.size === 0) ['expenses:read', 'expenses:write', 'categories:read', 'receipts:read'].forEach((s) => have.add(s));
  return AI_BUDGET_SCOPE_LIST.filter((s) => !have.has(s));
}

export interface AiBudgetConfig {
  clientId: string;
  clientSecret: string;
  apiUrl: string;
  authorizeUrl: string;
  tokenUrl: string;
  revokeUrl: string;
  redirectUri: string;
  frontendUrl: string;
}

const stripSlash = (s: string): string => s.trim().replace(/\/+$/, '');

/** Tokens and the client secret travel on these URLs: https only, http allowed outside production. */
function isAllowedUrl(url: string, production: boolean): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || (!production && protocol === 'http:');
  } catch {
    return false;
  }
}

/** Returns null (feature hidden) when any required setting is missing. */
export function getAiBudgetConfig(
  env: Record<string, string | undefined> = process.env,
  encryptionConfigured: boolean = cryptoService.isConfigured(),
): AiBudgetConfig | null {
  const clientId = (env.AI_BUDGET_CLIENT_ID ?? '').trim();
  const clientSecret = (env.AI_BUDGET_CLIENT_SECRET ?? '').trim();
  const backendUrl = stripSlash(env.BACKEND_URL ?? '');
  const frontendUrl = stripSlash(env.FRONTEND_URL ?? '');
  if (!clientId || !clientSecret || !backendUrl || !frontendUrl || !encryptionConfigured) return null;

  const apiUrl = stripSlash(env.AI_BUDGET_API_URL || 'https://api.ai-budget.pl');
  const authorizeUrl = stripSlash(env.AI_BUDGET_AUTHORIZE_URL || 'https://app.ai-budget.pl/authorize');
  const production = env.NODE_ENV === 'production';
  if (!isAllowedUrl(apiUrl, production) || !isAllowedUrl(authorizeUrl, production)) return null;
  return {
    clientId,
    clientSecret,
    apiUrl,
    authorizeUrl,
    tokenUrl: `${apiUrl}/oauth/token`,
    revokeUrl: `${apiUrl}/oauth/revoke`,
    redirectUri: `${backendUrl}/api/integrations/ai-budget/callback`,
    frontendUrl,
  };
}
