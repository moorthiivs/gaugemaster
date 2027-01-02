import { BadRequestException, ConflictException } from '@nestjs/common';
import { isEmail } from 'class-validator';

export const MIN_PASSWORD_LENGTH = 8;

/** Does not name the company that uses the address: that is private to the other tenant. */
export const EMAIL_IN_USE = 'This email address is already used by another account. Use a different one.';

/** Login emails are unique in the whole system and stored in one form: trimmed, lower case. */
export const normalizeEmail = (email: unknown): string => String(email ?? '').trim().toLowerCase();

export function requireValidEmail(email: unknown): string {
  const normalized = normalizeEmail(email);
  if (!isEmail(normalized)) {
    throw new BadRequestException('Enter a valid email address');
  }
  return normalized;
}

/** There is no default password: whoever creates an account must choose one. */
export function requirePassword(password: unknown): string {
  if (typeof password !== 'string' || password.trim().length < MIN_PASSWORD_LENGTH) {
    throw new BadRequestException(`A password of at least ${MIN_PASSWORD_LENGTH} characters is required`);
  }
  return password;
}

/** Two requests at the same moment both pass the check; the database then refuses the second one. */
export function rethrowEmailInUse(error: any): never {
  if ((error?.code ?? error?.driverError?.code) === '23505') {
    throw new ConflictException(EMAIL_IN_USE);
  }
  throw error;
}
