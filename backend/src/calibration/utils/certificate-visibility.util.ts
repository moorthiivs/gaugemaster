/**
 * Resolves whether the Standard Reference column/field should be displayed
 * on certificates and calibration templates.
 *
 * Precedence:
 * 1. Explicit per-template override (`true` = Always Show, `false` = Always Hide)
 * 2. Company-wide certificate configuration (`certConfig.showStandardReference === true`)
 * 3. Default `false` (disabled for non-NABL certificates)
 */
export function resolveShowStandardReference(
  templateOverride?: boolean | null,
  certConfig?: { showStandardReference?: boolean | null } | null,
): boolean {
  if (typeof templateOverride === 'boolean') {
    return templateOverride;
  }
  return certConfig?.showStandardReference === true;
}
