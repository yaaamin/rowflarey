// Browser side of passkeys: sign-in, adding one to the account, and confirming identity with one.
import {
  browserSupportsWebAuthn, browserSupportsWebAuthnAutofill, startAuthentication, startRegistration, WebAuthnAbortService, WebAuthnError,
  type PublicKeyCredentialCreationOptionsJSON, type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { get, post } from "./api";

export const passkeysSupported = () => browserSupportsWebAuthn();

export interface Passkey { id: string; name: string; createdAt: number; lastUsedAt: number | null; synced: boolean }
export interface PasskeyAccount { passkeys: Passkey[]; password: boolean; method: "password" | "code" | "oidc" }

const root = "/api/auth/passkeys";

/** True when the person closed or cancelled the browser's passkey dialog: not an error worth showing. */
export function cancelled(error: unknown): boolean {
  if (error instanceof WebAuthnError) {
    const cause = (error.cause as Error | undefined)?.name;
    return error.code === "ERROR_CEREMONY_ABORTED" || cause === "NotAllowedError" || cause === "AbortError";
  }
  return error instanceof Error && (error.name === "NotAllowedError" || error.name === "AbortError");
}

export function passkeyError(error: unknown): string {
  if (error instanceof WebAuthnError) {
    if (error.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") return "This device already has a passkey for your account.";
    if (error.code === "ERROR_INVALID_DOMAIN" || error.code === "ERROR_INVALID_RP_ID") return "Passkeys need this site to be opened at its HTTPS address (or localhost).";
  }
  return error instanceof Error ? error.message : String(error);
}

/** Signs in with a passkey the browser holds for this site. With autofill, waits for the person to pick one from the email field's suggestions. */
export async function signInWithPasskey(opts: { invite?: string; autofill?: boolean } = {}): Promise<void> {
  if (opts.autofill && !(await browserSupportsWebAuthnAutofill())) throw new DOMException("No autofill", "NotAllowedError");
  const optionsJSON = await post<PublicKeyCredentialRequestOptionsJSON>(`${root}/login/options`);
  const response = await startAuthentication({ optionsJSON, useBrowserAutofill: !!opts.autofill });
  await post(`${root}/login/verify`, { response, invite: opts.invite });
}

/** Stops a waiting autofill request, for example when the sign-in page closes. */
export const cancelPasskeyRequest = () => WebAuthnAbortService.cancelCeremony();

export const loadPasskeys = () => get<PasskeyAccount>(root);

/** Adds a passkey after the person proved their identity with `credential` (password, email code or "passkey"). */
export async function addPasskey(credential: string): Promise<Passkey> {
  const optionsJSON = await post<PublicKeyCredentialCreationOptionsJSON>(`${root}/register/options`, { credential });
  const response = await startRegistration({ optionsJSON });
  return post<Passkey>(`${root}/register`, { response, name: deviceName() });
}

/** Confirms identity with a passkey; the server then accepts the credential "passkey" for five minutes. */
export async function confirmWithPasskey(): Promise<void> {
  const optionsJSON = await post<PublicKeyCredentialRequestOptionsJSON>(`${root}/confirm/options`);
  const response = await startAuthentication({ optionsJSON });
  await post(`${root}/confirm`, { response });
}

export const snoozePasskeyPrompt = () => post(`${root}/prompt/snooze`);

/** A starting name for a new passkey, such as "Windows passkey". The person can rename it. */
function deviceName(): string {
  const ua = navigator.userAgent;
  const platform = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android"
    : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "";
  return platform ? `${platform} passkey` : "Passkey";
}
