import { BadRequestException } from '@nestjs/common';

export type NumberKind = 'cert' | 'ulr';
export type ResetFrequency = 'never' | 'monthly' | 'yearly' | 'financial_year' | 'custom';

/** The number settings of a company; only the fields used for numbering. */
export interface NumberConfig {
  certPrefix?: string;
  certSeparator?: string;
  certYearFormat?: string;
  certSeqLength?: number;
  certResetFrequency?: ResetFrequency;
  certCustomResetMonths?: number;
  certStartSeq?: number;
  ulrPrefix?: string;
  ulrSeparator?: string;
  ulrYearFormat?: string;
  ulrSeqLength?: number;
  ulrResetFrequency?: ResetFrequency;
  ulrCustomResetMonths?: number;
  ulrStartSeq?: number;
  /** NABL accreditation certificate number. When set, ULR numbers follow the NABL format. */
  ulrAccreditationNo?: string;
  /** Counters of the old version. Only read once, to continue from there. */
  certNextSeq?: number;
  certLastResetPeriod?: string;
  ulrNextSeq?: number;
  ulrLastResetPeriod?: string;
}

/** Everything needed to build the numbers of the running period. */
export interface NumberPlan {
  /** Each period has its own counter. */
  periodKey: string;
  /** Text before the running number. It differs in every period, so a restarted counter cannot repeat a number. */
  stem: string;
  seqLength: number;
  maxSeq: number;
  startSeq: number;
  /** Matches existing numbers of this counter; group 1 is the running number. */
  pattern: RegExp;
}

const MAX_SEQ = 2_000_000_000;
const ULR_DIGITS = 8;
// CC-1234 / TC-1234 / RC-1234, TC-12345, or the format of June 2026: NABL + field + MMYY + state + 5 digits
const ACCREDITATION = /^(?:[TCR]C\d{4}|TC\d{5}|NABL[A-Z](?:0[1-9]|1[0-2])\d{2}[A-Z]{2}\d{5})$/;

const cleanAccreditation = (value?: string) => (value || '').toUpperCase().replace(/[\s\-/.]/g, '');
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pad = (n: number) => String(n).padStart(2, '0');

/** Message for the admin when the accreditation number is not in a NABL format; null when it is fine or empty. */
export function accreditationError(value?: string): string | null {
  const clean = cleanAccreditation(value);
  if (!clean || ACCREDITATION.test(clean)) return null;
  return `"${value}" is not a NABL accreditation number. Examples: CC-1234, TC-12345, NABLC0626MP10001.`;
}

/** Period that `date` falls in. `suffix` must be part of the number when the year alone does not tell periods apart. */
function periodOf(frequency: ResetFrequency, customMonths: number | undefined, date: Date) {
  // Laboratories work on the Indian calendar; the server clock runs on UTC
  const india = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  const year = india.getUTCFullYear();
  const month = india.getUTCMonth();

  switch (frequency) {
    case 'monthly':
      return { key: `${year}-${pad(month + 1)}`, year, suffix: pad(month + 1) };
    case 'yearly':
      return { key: `${year}`, year };
    case 'financial_year': {
      const start = month >= 3 ? year : year - 1;
      return { key: `FY${start}-${start + 1}`, year: start, endYear: start + 1 };
    }
    case 'custom': {
      const interval = Math.max(1, Number(customMonths) || 1);
      if (interval <= 12) {
        const index = Math.floor(month / interval);
        return { key: `${year}-C${interval}M-P${index + 1}`, year, suffix: pad(index * interval + 1) };
      }
      const baseYear = 2026;
      const first = Math.floor(((year - baseYear) * 12 + month) / interval) * interval;
      const from = new Date(Date.UTC(baseYear, first, 1));
      const to = new Date(Date.UTC(baseYear, first + interval - 1, 1));
      const text = (d: Date) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}`;
      return { key: `C${interval}M-${text(from)}-${text(to)}`, year: from.getUTCFullYear(), suffix: pad(from.getUTCMonth() + 1) };
    }
    default:
      return { key: 'all', year };
  }
}

export function numberPlan(config: NumberConfig | null | undefined, kind: NumberKind, now = new Date()): NumberPlan {
  const c = config || {};

  if (kind === 'ulr' && cleanAccreditation(c.ulrAccreditationNo)) {
    const error = accreditationError(c.ulrAccreditationNo);
    if (error) throw new BadRequestException(error);
    // NABL: accreditation number + 2-digit year + 8-digit running number that restarts every calendar year
    const { year } = periodOf('yearly', undefined, now);
    const stem = `${cleanAccreditation(c.ulrAccreditationNo)}${String(year).slice(-2)}`;
    return {
      periodKey: `NABL-${year}`,
      stem,
      seqLength: ULR_DIGITS,
      maxSeq: 10 ** ULR_DIGITS - 1,
      startSeq: 0,
      pattern: new RegExp(`^${escape(stem)}(\\d{${ULR_DIGITS}})$`),
    };
  }

  const [prefix, separator, yearFormat, seqLength, frequency, customMonths, startSeq] =
    kind === 'cert'
      ? [c.certPrefix || 'CAL/CERT', c.certSeparator || '/', c.certYearFormat, c.certSeqLength, c.certResetFrequency, c.certCustomResetMonths, c.certStartSeq]
      : [c.ulrPrefix || 'ULR', c.ulrSeparator || '/', c.ulrYearFormat, c.ulrSeqLength, c.ulrResetFrequency, c.ulrCustomResetMonths, c.ulrStartSeq];

  const period = periodOf(frequency || 'never', customMonths, now);
  let yearText = yearFormat === 'YY' ? pad(period.year % 100) : String(period.year);
  if (period.endYear) yearText += `-${pad(period.endYear % 100)}`;
  const stem = [prefix, yearText, ...(period.suffix ? [period.suffix] : []), ''].join(separator);

  return {
    periodKey: period.key,
    stem,
    seqLength: Number(seqLength) || 5,
    maxSeq: MAX_SEQ,
    startSeq: Number(startSeq) || 0,
    pattern:
      period.key === 'all'
        ? // one counter for all years: numbers of earlier years count too
          new RegExp(`^${escape(prefix + separator)}(?:\\d{4}|\\d{2})${escape(separator)}(\\d{1,10})$`)
        : new RegExp(`^${escape(stem)}(\\d{1,10})$`),
  };
}

export function buildNumber(plan: NumberPlan, seq: number): string {
  if (seq > plan.maxSeq) throw new BadRequestException(`The running number cannot go over ${plan.maxSeq}.`);
  return `${plan.stem}${String(seq).padStart(plan.seqLength, '0')}`;
}

/** Running number of an existing number, or 0 when it belongs to another counter. */
export function sequenceOf(plan: NumberPlan, number: string): number {
  const match = plan.pattern.exec(number);
  return match ? Number(match[1]) : 0;
}

/** Counter that the old version kept in the settings, if it belongs to the running period. */
export function legacyCounter(config: NumberConfig | null | undefined, kind: NumberKind, plan: NumberPlan): number {
  const [counter, period] =
    kind === 'cert'
      ? [config?.certNextSeq, config?.certLastResetPeriod]
      : [config?.ulrNextSeq, config?.ulrLastResetPeriod];
  return plan.periodKey === 'all' || plan.periodKey === period ? Number(counter) || 0 : 0;
}
