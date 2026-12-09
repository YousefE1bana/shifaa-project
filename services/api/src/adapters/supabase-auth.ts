import { randomUUID } from 'node:crypto';

import {
  SupabaseJwtVerifier,
  latestQualifyingFactorAt,
  type ContinuityAuthPort,
  type NativeFactorSummary,
  type NativeRecoveryOtpSession,
  type NativeSessionProjection,
  type NativeTotpEnrollment,
  type VerifiedContinuitySession,
} from '@shifaa/auth';
import { hasFreshQualifyingMfa } from '@shifaa/core';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import { ApiPolicyError } from '../modules/identity-onboarding/errors.js';
import type { AuthIssuer, AuthSession } from '../modules/identity-onboarding/ports.js';

type EmailChallenge = { email: string; subjectId: string; type: 'signup' | 'email'; exp: number };
type TotpChallenge = {
  type: 'totp';
  subjectId: string;
  sessionId: string;
  factorId: string;
  providerChallengeId: string;
  accessToken: string;
  exp: number;
};
type ChallengePayload = EmailChallenge | TotpChallenge;

export interface SupabaseAuthOptions {
  url: string;
  anonKey: string;
  jwksUrl: string;
  issuer: string;
  audience: string;
  totpFactors?: ReadonlyMap<string, string>;
}

export class SupabaseAuthIssuer implements AuthIssuer, ContinuityAuthPort {
  private readonly client: SupabaseClient;
  private readonly verifier: SupabaseJwtVerifier;
  private readonly challenges = new Map<string, ChallengePayload>();

  public constructor(private readonly options: SupabaseAuthOptions) {
    this.client = createClient(options.url, options.anonKey, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    });
    this.verifier = new SupabaseJwtVerifier(options.jwksUrl, options.issuer, options.audience);
  }

  public async ready(): Promise<void> {
    const response = await fetch(this.options.jwksUrl, { signal: AbortSignal.timeout(5_000) });
    if (!response.ok) throw new Error('Supabase Auth JWKS is unavailable.');
    const body = (await response.json()) as { keys?: unknown[] };
    if (!body.keys?.length) throw new Error('Supabase Auth JWKS has no signing keys.');
  }

  public async register(
    handle: string,
    password: string,
  ): Promise<{ subjectId: string; challengeId: string }> {
    const { data, error } = await this.client.auth.signUp({ email: handle, password });
    if (error || !data.user?.id) {
      throw new ApiPolicyError(
        'registration-failed',
        409,
        error?.message ?? 'Registration failed.',
      );
    }
    return {
      subjectId: data.user.id,
      challengeId: this.createChallenge({
        email: handle,
        subjectId: data.user.id,
        type: 'signup',
        exp: Date.now() + 10 * 60_000,
      }),
    };
  }

  public async login(
    handle: string,
    password: string,
  ): Promise<{ subjectId: string; challengeId: string }> {
    const client = this.createUserClient();
    const passwordResult = await client.auth.signInWithPassword({ email: handle, password });
    if (
      passwordResult.error &&
      (!passwordResult.error.status || passwordResult.error.status >= 500)
    ) {
      throw new ApiPolicyError('vendor-unavailable', 503, 'Native authentication is unavailable.');
    }
    if (passwordResult.error || !passwordResult.data.user?.id) {
      throw new ApiPolicyError('authentication-failed', 401, 'Email or password is incorrect.');
    }
    const subjectId = passwordResult.data.user.id;
    const factorId = this.options.totpFactors?.get(subjectId);
    if (factorId) {
      return this.startTotpChallenge(
        client,
        subjectId,
        factorId,
        passwordResult.data.session?.access_token,
      );
    }
    const otpResult = await this.createUserClient().auth.signInWithOtp({
      email: handle,
      options: { shouldCreateUser: false },
    });
    if (otpResult.error)
      throw new ApiPolicyError('otp-delivery-failed', 503, 'Could not send the verification code.');
    return {
      subjectId: passwordResult.data.user.id,
      challengeId: this.createChallenge({
        email: handle,
        subjectId: passwordResult.data.user.id,
        type: 'email',
        exp: Date.now() + 10 * 60_000,
      }),
    };
  }

  private async startTotpChallenge(
    client: SupabaseClient,
    subjectId: string,
    factorId: string,
    accessToken: string | undefined,
  ): Promise<{ subjectId: string; challengeId: string }> {
    const claims = accessToken ? await this.verifyAccessToken(accessToken) : undefined;
    if (!accessToken || !claims || claims.subjectId !== subjectId) {
      throw new ApiPolicyError('authentication-failed', 401, 'Native authentication failed.');
    }
    const factors = await this.listFactors(accessToken);
    if (!factors.some((factor) => factor.id === factorId)) {
      throw new ApiPolicyError('mfa-required', 403, 'Complete the required verification.');
    }
    const pending = await client.auth.mfa.challenge({ factorId });
    const expiresAt = pending.data?.expires_at;
    if (
      pending.error ||
      !pending.data?.id ||
      !Number.isSafeInteger(expiresAt) ||
      expiresAt === undefined ||
      expiresAt * 1000 <= Date.now()
    ) {
      throw new ApiPolicyError('vendor-unavailable', 503, 'Native verification is unavailable.');
    }
    return {
      subjectId,
      challengeId: this.createChallenge({
        type: 'totp',
        subjectId,
        sessionId: claims.sessionId,
        factorId,
        providerChallengeId: pending.data.id,
        accessToken,
        exp: Math.min(expiresAt, claims.expiresAt) * 1000,
      }),
    };
  }

  public async verifyOtp(challengeId: string, code: string): Promise<AuthSession> {
    const challenge = this.readChallenge(challengeId);
    if (challenge.type === 'totp') {
      this.challenges.delete(challengeId);
      return this.verifyLoginTotp(challenge, code);
    }
    const { data, error } = await this.createUserClient().auth.verifyOtp({
      email: challenge.email,
      token: code,
      type: challenge.type,
    });
    if (error || !data.session?.access_token || data.user?.id !== challenge.subjectId) {
      throw new ApiPolicyError('otp-invalid', 401, 'The verification code is invalid or expired.');
    }
    const verified = await this.verifier.verify(data.session.access_token);
    if (!verified || verified.subjectId !== challenge.subjectId) {
      throw new ApiPolicyError('session-invalid', 401, 'The issued session could not be verified.');
    }
    this.challenges.delete(challengeId);
    return {
      subjectId: verified.subjectId,
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      aal: verified.aal,
      sessionId: verified.sessionId,
    };
  }

  private async verifyLoginTotp(challenge: TotpChallenge, code: string): Promise<AuthSession> {
    const { data, error } = await this.createUserClient(challenge.accessToken).auth.mfa.verify({
      factorId: challenge.factorId,
      challengeId: challenge.providerChallengeId,
      code,
    });
    if (error && (!error.status || error.status >= 500)) {
      throw new ApiPolicyError('vendor-unavailable', 503, 'Native verification is unavailable.');
    }
    if (error || !data?.access_token) {
      throw new ApiPolicyError('otp-invalid', 401, 'The verification code is invalid or expired.');
    }
    const verified = await this.verifyAccessToken(data.access_token);
    const totpAt = verified && latestQualifyingFactorAt(verified.amr);
    const now = Math.floor(Date.now() / 1000);
    if (
      !verified ||
      verified.subjectId !== challenge.subjectId ||
      verified.sessionId !== challenge.sessionId ||
      verified.aal !== 2 ||
      totpAt === undefined ||
      !hasFreshQualifyingMfa(now - totpAt, 'aal2')
    ) {
      throw new ApiPolicyError('session-invalid', 401, 'The issued session could not be verified.');
    }
    return {
      subjectId: verified.subjectId,
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      aal: verified.aal,
      sessionId: verified.sessionId,
    };
  }

  public async resolveSession(accessToken: string): Promise<AuthSession | undefined> {
    const verified = await this.verifier.verify(accessToken);
    return verified
      ? {
          subjectId: verified.subjectId,
          accessToken,
          aal: verified.aal,
          sessionId: verified.sessionId,
        }
      : undefined;
  }

  public async verifyAccessToken(
    accessToken: string,
  ): Promise<VerifiedContinuitySession | undefined> {
    const verified = await this.verifier.verify(accessToken);
    const expiresAt = verified?.payload.exp;
    if (!verified || typeof expiresAt !== 'number') return undefined;
    return {
      subjectId: verified.subjectId,
      sessionId: verified.sessionId,
      aal: verified.aal,
      amr: verified.amr,
      expiresAt,
    };
  }

  public async refresh(refreshToken: string): Promise<NativeSessionProjection> {
    const client = this.createUserClient();
    const { data, error } = await client.auth.refreshSession({ refresh_token: refreshToken });
    const session = data.session;
    if (error || !session?.access_token || !session.refresh_token || !session.expires_at)
      throw new ApiPolicyError('session-expired', 401, 'The session cannot be refreshed.');
    const verified = await this.verifier.verify(session.access_token);
    if (!verified) throw new ApiPolicyError('session-revoked', 401, 'The session is not current.');
    return {
      accessToken: session.access_token,
      refreshToken: session.refresh_token,
      sessionId: verified.sessionId,
      assurance: verified.aal === 2 ? 'aal2' : 'aal1',
      expiresAt: new Date(session.expires_at * 1_000).toISOString(),
    };
  }

  public async logout(accessToken: string, scope: 'local' | 'global'): Promise<void> {
    const response = await fetch(`${this.options.url}/auth/v1/logout?scope=${scope}`, {
      method: 'POST',
      headers: { apikey: this.options.anonKey, authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok)
      throw new ApiPolicyError('vendor-unavailable', 503, 'Native session revocation failed.');
  }

  public async listFactors(accessToken: string): Promise<readonly NativeFactorSummary[]> {
    const { data, error } = await this.createUserClient(accessToken).auth.mfa.listFactors();
    if (error)
      throw new ApiPolicyError('vendor-unavailable', 503, 'Native factors are unavailable.');
    return data.totp
      .filter((factor) => factor.status === 'verified')
      .map((factor) => ({
        id: factor.id,
        type: 'totp' as const,
        status: 'verified' as const,
        friendlyName: factor.friendly_name ?? null,
        createdAt: factor.created_at,
      }));
  }

  public async enrollTotp(
    accessToken: string,
    friendlyName?: string,
  ): Promise<NativeTotpEnrollment> {
    const { data, error } = await this.createUserClient(accessToken).auth.mfa.enroll({
      factorType: 'totp',
      ...(friendlyName ? { friendlyName } : {}),
    });
    if (error || data.type !== 'totp')
      throw new ApiPolicyError('vendor-unavailable', 503, 'Native TOTP enrollment failed.');
    return { enrollmentId: data.id, secret: data.totp.secret, qrUri: data.totp.qr_code };
  }

  public async verifyTotp(accessToken: string, enrollmentId: string, code: string) {
    const client = this.createUserClient(accessToken);
    const challenge = await client.auth.mfa.challenge({ factorId: enrollmentId });
    if (challenge.error || !challenge.data.id)
      throw new ApiPolicyError('factor-code-invalid', 422, 'The factor code is invalid.');
    const verified = await client.auth.mfa.verify({
      factorId: enrollmentId,
      challengeId: challenge.data.id,
      code,
    });
    if (verified.error || !verified.data)
      throw new ApiPolicyError('factor-code-invalid', 422, 'The factor code is invalid.');
    const elevated = await this.verifier.verify(verified.data.access_token);
    if (!elevated)
      throw new ApiPolicyError(
        'vendor-unavailable',
        503,
        'Elevated native session is unavailable.',
      );
    const factors = await this.listFactors(verified.data.access_token);
    const factor = factors.find((entry) => entry.id === enrollmentId);
    if (!factor)
      throw new ApiPolicyError('vendor-unavailable', 503, 'Verified factor is unavailable.');
    return {
      factor,
      session: {
        accessToken: verified.data.access_token,
        refreshToken: verified.data.refresh_token,
        sessionId: elevated.sessionId,
        assurance: elevated.aal === 2 ? ('aal2' as const) : ('aal1' as const),
        expiresAt: new Date(Date.now() + verified.data.expires_in * 1_000).toISOString(),
      },
    };
  }

  public async unenrollFactor(accessToken: string, factorId: string): Promise<void> {
    const { error } = await this.createUserClient(accessToken).auth.mfa.unenroll({ factorId });
    if (error) {
      if (error.status === 404)
        throw new ApiPolicyError('not-found', 404, 'The factor is no longer present.');
      throw new ApiPolicyError('vendor-unavailable', 503, 'Native factor removal failed.');
    }
  }

  public async startRecovery(handle: string): Promise<void> {
    const { error } = await this.createUserClient().auth.resetPasswordForEmail(handle);
    if (error) throw new ApiPolicyError('vendor-unavailable', 503, 'Recovery delivery failed.');
  }

  public async redeemRecoveryOtp(
    handle: string,
    recoveryOtp: string,
  ): Promise<NativeRecoveryOtpSession> {
    const { data, error } = await this.createUserClient().auth.verifyOtp({
      email: handle,
      token: recoveryOtp,
      type: 'recovery',
    });
    if (
      !data.session?.access_token ||
      !data.session.refresh_token ||
      !data.session.expires_at ||
      error
    )
      throw new ApiPolicyError(
        'recovery-challenge-invalid',
        401,
        'The recovery code is invalid or expired.',
      );
    const verified = await this.verifier.verify(data.session.access_token);
    const user = data.user;
    const verifiedHandle = user?.email?.trim().toLowerCase();
    if (!verified || !user || !verifiedHandle || user.id !== verified.subjectId)
      throw new ApiPolicyError(
        'recovery-challenge-invalid',
        401,
        'The recovery code is invalid or expired.',
      );
    return {
      subjectId: verified.subjectId,
      handle: verifiedHandle,
      session: {
        accessToken: data.session.access_token,
        refreshToken: data.session.refresh_token,
        sessionId: verified.sessionId,
        assurance: verified.aal === 2 ? 'aal2' : 'aal1',
        expiresAt: new Date(data.session.expires_at * 1_000).toISOString(),
      },
    };
  }

  public async updateRecoveredCredential(
    accessToken: string,
    newCredential: string,
  ): Promise<void> {
    const response = await fetch(`${this.options.url}/auth/v1/user`, {
      method: 'PUT',
      headers: {
        apikey: this.options.anonKey,
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ password: newCredential }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok)
      throw new ApiPolicyError('vendor-unavailable', 503, 'Credential replacement failed.');
  }

  public async signInWithPassword(
    handle: string,
    credential: string,
  ): Promise<NativeSessionProjection> {
    const { data, error } = await this.createUserClient().auth.signInWithPassword({
      email: handle,
      password: credential,
    });
    if (
      !data.session?.access_token ||
      !data.session.refresh_token ||
      !data.session.expires_at ||
      error
    )
      throw new ApiPolicyError('vendor-unavailable', 503, 'Fresh native session issuance failed.');
    const verified = await this.verifier.verify(data.session.access_token);
    if (!verified)
      throw new ApiPolicyError('vendor-unavailable', 503, 'Fresh native session issuance failed.');
    return {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      sessionId: verified.sessionId,
      assurance: verified.aal === 2 ? 'aal2' : 'aal1',
      expiresAt: new Date(data.session.expires_at * 1_000).toISOString(),
    };
  }

  private createUserClient(accessToken?: string): SupabaseClient {
    return createClient(this.options.url, this.options.anonKey, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
      ...(accessToken ? { global: { headers: { Authorization: `Bearer ${accessToken}` } } } : {}),
    });
  }

  private createChallenge(payload: ChallengePayload): string {
    const now = Date.now();
    for (const [id, previous] of this.challenges) {
      if (
        previous.exp <= now ||
        (payload.type === 'totp' &&
          previous.type === 'totp' &&
          previous.subjectId === payload.subjectId)
      ) {
        this.challenges.delete(id);
      }
    }
    const id = randomUUID();
    this.challenges.set(id, payload);
    return id;
  }

  private readChallenge(value: string): ChallengePayload {
    const payload = this.challenges.get(value);
    if (!payload || payload.exp <= Date.now()) {
      this.challenges.delete(value);
      throw new ApiPolicyError(
        'otp-challenge-invalid',
        401,
        'The verification challenge is invalid or expired.',
      );
    }
    return payload;
  }
}
