export interface RouteClaim {
  id: string;
  isActive: boolean;
  pathPattern: string;
  scope: 'EXACT' | 'PREFIX' | 'SITE' | 'SITE_SUBTREE';
  targetKind: 'CDN_BUNDLE' | 'INTERNAL_MODULE';
}

export interface UserError {
  message: string;
  code?: string | null;
  field?: readonly string[] | null;
}

export function normalizeRoute(route: string): string {
  return route
    .split('/')
    .filter((segment) => segment.length > 0)
    .join('/')
    .toLowerCase();
}

export function isScopeChangeRefusal(errors: readonly UserError[]): boolean {
  return errors.some(
    (error) =>
      error.code === 'CONFLICT' && error.field?.at(-1) === 'scope',
  );
}

export function findClaimForRoute(
  claims: readonly RouteClaim[],
  route: string,
): RouteClaim | null {
  const wanted = normalizeRoute(route);

  return (
    claims.find(
      (claim) =>
        claim.pathPattern === wanted &&
        claim.targetKind === 'CDN_BUNDLE' &&
        claim.isActive,
    ) ?? null
  );
}

const SCOPE_BREADTH: Record<RouteClaim['scope'], number> = {
  EXACT: 0,
  PREFIX: 1,
  SITE: 2,
  SITE_SUBTREE: 1,
};

export function classifyScopeChange(
  from: RouteClaim['scope'],
  to: RouteClaim['scope'],
): 'LATERAL' | 'NARROW' | 'SAME' | 'WIDEN' {
  if (from === to) return 'SAME';

  const fromBreadth = SCOPE_BREADTH[from];
  const toBreadth = SCOPE_BREADTH[to];

  if (fromBreadth === undefined || toBreadth === undefined) return 'NARROW';
  if (toBreadth > fromBreadth) return 'WIDEN';
  if (toBreadth < fromBreadth) return 'NARROW';

  return 'LATERAL';
}
