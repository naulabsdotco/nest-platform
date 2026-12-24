export interface CredentialAttempt {
  readonly flow: 'login' | 'forgot-password';
  readonly email: string;
  readonly ip?: string;
}

export interface CredentialAttemptLimiter {
  /** Spend the attempt budget; throw before credential work to refuse. */
  spend(attempt: CredentialAttempt): Promise<void>;
}
