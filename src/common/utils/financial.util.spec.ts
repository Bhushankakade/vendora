import {
  computeCommissionPaise,
  extractGstFromInclusive,
  getIndianFinancialYear,
} from './financial.util';

describe('Financial & GST Utilities', () => {
  it('extracts CGST + SGST evenly for intra-state GST-inclusive price', () => {

    const res = extractGstFromInclusive(11800, 1800, false);
    expect(res).toEqual({
      grossPaise: 11800,
      taxableValuePaise: 10000,
      taxPaise: 1800,
      cgstPaise: 900,
      sgstPaise: 900,
      igstPaise: 0,
    });
  });

  it('extracts IGST for inter-state GST-inclusive price', () => {
    const res = extractGstFromInclusive(11800, 1800, true);
    expect(res).toEqual({
      grossPaise: 11800,
      taxableValuePaise: 10000,
      taxPaise: 1800,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 1800,
    });
  });

  it('computes commission in paise from basis points', () => {
    expect(computeCommissionPaise(100000, 1000)).toBe(10000);
    expect(computeCommissionPaise(50000, 850)).toBe(4250);
  });

  it('calculates Indian financial year correctly across April 1 boundary', () => {

    expect(getIndianFinancialYear(new Date('2026-03-31T10:00:00+05:30'))).toBe(
      '2025-26',
    );

    expect(getIndianFinancialYear(new Date('2026-04-01T10:00:00+05:30'))).toBe(
      '2026-27',
    );
  });
});
