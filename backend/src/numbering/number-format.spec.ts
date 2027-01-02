import { accreditationError, buildNumber, legacyCounter, numberPlan, sequenceOf } from './number-format';

const at = (iso: string) => new Date(iso);
const cert = (config: any, iso = '2027-01-15T06:00:00Z') => numberPlan(config, 'cert', at(iso));
const ulr = (config: any, iso = '2027-01-15T06:00:00Z') => numberPlan(config, 'ulr', at(iso));

describe('number format', () => {
  it('keeps the format customers already use', () => {
    expect(buildNumber(cert(undefined), 828)).toBe('CAL/CERT/2027/00828');
    expect(buildNumber(cert({ certPrefix: 'AB', certSeparator: '-', certYearFormat: 'YY', certSeqLength: 4 }), 7)).toBe('AB-27-0007');
    expect(buildNumber(ulr({}), 1)).toBe('ULR/2027/00001');
  });

  it('uses the Indian calendar day, also when the server clock is UTC', () => {
    expect(buildNumber(cert({}, '2026-12-31T20:00:00Z'), 1)).toBe('CAL/CERT/2027/00001');
  });

  it.each([
    ['monthly', undefined, '2027-01-15', '2027-02-15'],
    ['yearly', undefined, '2026-12-15', '2027-01-15'],
    ['financial_year', undefined, '2027-03-15', '2027-04-15'],
    ['custom', 3, '2027-03-15', '2027-04-15'],
    ['custom', 18, '2027-06-15', '2027-07-15'],
  ])('a %s reset (%s) never gives the same number in two periods', (frequency, months, before, after) => {
    const config = { certResetFrequency: frequency, certCustomResetMonths: months };
    const a = cert(config, `${before}T06:00:00Z`);
    const b = cert(config, `${after}T06:00:00Z`);
    expect(a.periodKey).not.toBe(b.periodKey);
    expect(buildNumber(a, 1)).not.toBe(buildNumber(b, 1));
  });

  it('shows the month or the financial year in the number when the counter restarts on it', () => {
    expect(buildNumber(cert({ certResetFrequency: 'monthly' }), 1)).toBe('CAL/CERT/2027/01/00001');
    expect(buildNumber(cert({ certResetFrequency: 'financial_year' }), 1)).toBe('CAL/CERT/2026-27/00001');
    expect(buildNumber(cert({ certResetFrequency: 'yearly' }), 1)).toBe('CAL/CERT/2027/00001');
  });

  it('reads the counter back from existing numbers', () => {
    const never = cert({});
    expect(sequenceOf(never, 'CAL/CERT/2026/00823')).toBe(823); // continuous: also earlier years
    expect(sequenceOf(never, 'CAL/CERT/2026/12/00823')).toBe(0);
    expect(sequenceOf(never, 'OTHER/2026/00900')).toBe(0);
    const yearly = cert({ certResetFrequency: 'yearly' });
    expect(sequenceOf(yearly, 'CAL/CERT/2026/00823')).toBe(0);
    expect(sequenceOf(yearly, 'CAL/CERT/2027/00012')).toBe(12);
  });

  it('takes over the counter of the old settings only for the running period', () => {
    expect(legacyCounter({ certNextSeq: 827 }, 'cert', cert({}))).toBe(827);
    const yearly = { certResetFrequency: 'yearly' as const, certNextSeq: 500 };
    expect(legacyCounter({ ...yearly, certLastResetPeriod: '2026' }, 'cert', cert(yearly))).toBe(0);
    expect(legacyCounter({ ...yearly, certLastResetPeriod: '2027' }, 'cert', cert(yearly))).toBe(500);
  });
});

describe('NABL ULR number (clarification of 15.06.2026)', () => {
  it.each([
    ['CC-1234', 'CC12342700000001'],
    ['TC-12345', 'TC123452700000001'],
    ['nablc0626mp10001', 'NABLC0626MP100012700000001'],
  ])('%s gives %s', (accreditation, expected) => {
    expect(buildNumber(ulr({ ulrAccreditationNo: accreditation, ulrPrefix: 'ULR' }), 1)).toBe(expected);
  });

  it('restarts every calendar year whatever reset is chosen', () => {
    const config = { ulrAccreditationNo: 'CC-1234', ulrResetFrequency: 'never' as const, ulrNextSeq: 40 };
    expect(ulr(config, '2026-12-15T06:00:00Z').periodKey).not.toBe(ulr(config).periodKey);
    expect(legacyCounter(config, 'ulr', ulr(config))).toBe(0);
  });

  it('refuses an accreditation number that is not in a NABL format', () => {
    for (const ok of ['', undefined, 'CC-1234', 'CC 1234', 'TC-12345', 'NABLT0526MP20001']) expect(accreditationError(ok)).toBeNull();
    for (const bad of ['CC-123', 'CC-12345', 'XX-1234', 'NABLC1326MP10001', 'hello']) expect(accreditationError(bad)).toMatch(/accreditation number/i);
  });

  it('does not go over 8 digits', () => {
    expect(() => buildNumber(ulr({ ulrAccreditationNo: 'CC-1234' }), 100000000)).toThrow(/99999999/);
  });
});
