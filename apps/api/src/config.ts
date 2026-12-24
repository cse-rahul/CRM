import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(3000),
  DATABASE_URL: z.string().url(),
  JWT_ACCESS_SECRET: z.string().min(16, 'JWT_ACCESS_SECRET must be at least 16 characters'),
  /** 32 bytes, base64. Encrypts TOTP seeds and other secrets at rest. */
  ENCRYPTION_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'ENCRYPTION_KEY must be 32 bytes, base64-encoded'),
  /** Number of reverse proxies in front of the API, for the client IP (express "trust proxy"). */
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),

  /** Where the web app runs: links in emails and the page OAuth sign-in returns to. */
  WEB_URL: z.string().url().default('http://localhost:5173'),
  /** The API as browsers reach it (OAuth redirect URIs). Defaults to WEB_URL + /api/v1 (the Vite proxy). */
  PUBLIC_API_URL: z.string().url().optional(),
  /** Anyone may create an organisation from the sign-up page. */
  SIGNUP_ENABLED: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
  TRIAL_DAYS: z.coerce.number().int().min(0).max(365).default(14),
  /** Days an import's rows (the file as uploaded) are kept after it finishes, for its result sheets and Undo. */
  IMPORT_ROW_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  /** Days before an upload that was never run is cancelled and its rows removed. */
  IMPORT_ABANDONED_DAYS: z.coerce.number().int().min(1).max(365).default(7),

  /** Sign in with Google / Microsoft / Zoho: a provider shows on the login page once both values are set. */
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  MICROSOFT_CLIENT_ID: z.string().optional(),
  MICROSOFT_CLIENT_SECRET: z.string().optional(),
  /** "common" (work and personal accounts), "organizations", or one Entra tenant id. */
  MICROSOFT_TENANT: z.string().default('common'),
  ZOHO_CLIENT_ID: z.string().optional(),
  ZOHO_CLIENT_SECRET: z.string().optional(),
  /** Zoho data centre of the OAuth client: https://accounts.zoho.in, .com, .eu … */
  ZOHO_ACCOUNTS_URL: z.string().url().default('https://accounts.zoho.in'),

  /** Outgoing mail (verification, password reset). Mailpit locally: localhost:1025, UI on :8025. */
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().default(1025),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_SECURE: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  /** Brevo's HTTPS API key: sends over port 443 where a host blocks SMTP ports (Render's free plan). Wins over SMTP_HOST. */
  BREVO_API_KEY: z.string().optional(),
  MAIL_FROM: z.string().default('Nimit360 <no-reply@localhost>'),
});

export type Config = z.infer<typeof schema>;

let cached: Config | undefined;

export function config(): Config {
  if (!cached) {
    const parsed = schema.safeParse(process.env);
    if (!parsed.success) {
      const problems = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
      throw new Error(`Invalid environment:\n${problems}`);
    }
    cached = parsed.data;
  }
  return cached;
}

/** Tests change env between suites. */
export function resetConfigCache(): void {
  cached = undefined;
}
