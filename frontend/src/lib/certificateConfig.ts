import httpClient from "@/lib/httpClient";

export interface CertificateVisibilityConfig {
  showStandardReference?: boolean | null;
  [key: string]: any;
}

let memoryCertConfigCache: CertificateVisibilityConfig | null = null;
let memoryCertConfigCacheCompanyId: string | null = null;
let inFlightConfigPromise: Promise<CertificateVisibilityConfig | null> | null = null;
let inFlightCompanyId: string | null = null;

/**
 * Returns the cached company certificate configuration when it matches the active companyId.
 */
export function getCachedCertificateConfig(companyId?: string | null): CertificateVisibilityConfig | null {
  const normalized = companyId || null;
  if (memoryCertConfigCache && memoryCertConfigCacheCompanyId === normalized) {
    return memoryCertConfigCache;
  }
  return null;
}

/**
 * Clears the cached company certificate configuration (e.g. after Settings save).
 */
export function invalidateCertificateConfigCache(): void {
  memoryCertConfigCache = null;
  memoryCertConfigCacheCompanyId = null;
  inFlightConfigPromise = null;
  inFlightCompanyId = null;
}

/**
 * Fetches and caches the active company's certificateConfig from Settings.
 */
export async function fetchCertificateConfig(
  userId?: string,
  companyId?: string | null,
): Promise<CertificateVisibilityConfig | null> {
  const normalizedCompany = companyId || "";
  const cached = getCachedCertificateConfig(normalizedCompany || null);
  if (cached) return cached;
  if (!userId) return null;

  if (inFlightConfigPromise && inFlightCompanyId === (normalizedCompany || null)) {
    return inFlightConfigPromise;
  }

  inFlightCompanyId = normalizedCompany || null;
  inFlightConfigPromise = httpClient
    .get("/settings/fetchmailconfig", {
      params: { userId, companyId: normalizedCompany },
    })
    .then((res) => {
      const cfg = res.data?.certificateConfig ?? {};
      memoryCertConfigCache = cfg;
      memoryCertConfigCacheCompanyId = normalizedCompany || null;
      return cfg;
    })
    .catch(() => null)
    .finally(() => {
      inFlightConfigPromise = null;
      inFlightCompanyId = null;
    });

  return inFlightConfigPromise;
}

/**
 * Resolves whether the Standard Reference column/field should be shown.
 * Precedence: per-template explicit override (`true` | `false`) -> company setting (`showStandardReference === true`) -> `false` (disabled by default).
 */
export function resolveShowStandardReference(
  templateOverride?: boolean | null,
  certConfig?: CertificateVisibilityConfig | null,
): boolean {
  if (typeof templateOverride === "boolean") {
    return templateOverride;
  }
  return certConfig?.showStandardReference === true;
}
