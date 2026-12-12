/**
 * Financial & Indian GST utilities (all monetary values are integer paise).
 */

export interface GstBreakdown {
  grossPaise: number;
  taxableValuePaise: number;
  taxPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
}

/**
 * Product prices in Vendora are GST-inclusive (PRD §9.2).
 * Extracts taxable value and GST components from a GST-inclusive amount.
 */
export function extractGstFromInclusive(
  inclusivePaise: number,
  gstRateBps: number,
  isInterState: boolean,
): GstBreakdown {
  if (inclusivePaise <= 0 || gstRateBps <= 0) {
    return {
      grossPaise: Math.max(0, inclusivePaise),
      taxableValuePaise: Math.max(0, inclusivePaise),
      taxPaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
    };
  }

  // taxable = round(inclusive * 10000 / (10000 + gstRateBps))
  const taxableValuePaise = Math.round(
    (inclusivePaise * 10000) / (10000 + gstRateBps),
  );
  const taxPaise = inclusivePaise - taxableValuePaise;

  if (isInterState) {
    return {
      grossPaise: inclusivePaise,
      taxableValuePaise,
      taxPaise,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: taxPaise,
    };
  }

  const cgstPaise = Math.floor(taxPaise / 2);
  const sgstPaise = taxPaise - cgstPaise;
  return {
    grossPaise: inclusivePaise,
    taxableValuePaise,
    taxPaise,
    cgstPaise,
    sgstPaise,
    igstPaise: 0,
  };
}

/**
 * Computes platform commission in paise from gross/net amount and basis points (100 bps = 1%).
 */
export function computeCommissionPaise(
  amountPaise: number,
  commissionRateBps: number,
): number {
  if (amountPaise <= 0 || commissionRateBps <= 0) return 0;
  return Math.round((amountPaise * commissionRateBps) / 10000);
}

/**
 * Returns the Indian Financial Year string (April 1 - March 31), e.g., "2026-27".
 */
export function getIndianFinancialYear(date: Date = new Date()): string {
  // Convert to IST (+05:30)
  const istMs = date.getTime() + 5.5 * 60 * 60 * 1000;
  const ist = new Date(istMs);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth() + 1; // 1..12
  const fyStart = month >= 4 ? year : year - 1;
  const fyEndShort = String((fyStart + 1) % 100).padStart(2, '0');
  return `${fyStart}-${fyEndShort}`;
}

/**
 * Generates human-readable reference numbers with timestamp + random suffix.
 */
export function generateReferenceCode(prefix: string): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const rand = Math.random().toString(36).substring(2, 8).toUpperCase();
  return `${prefix}-${y}${m}${d}-${rand}`;
}
