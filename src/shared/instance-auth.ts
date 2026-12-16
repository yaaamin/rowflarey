export interface Connector {
  id: string;
  kind: "google" | "microsoft" | "custom";
  label: string;
  issuer: string;
  client: string;
  acr: string;
}

export const googleIssuer = "https://accounts.google.com";
export const microsoftIssuer = (tenant: string) => `https://login.microsoftonline.com/${tenant}/v2.0`;
export const callbackUrl = (base: string, id: string) => id === "legacy" ? base : `${base}/${id}`;

export interface AuthForm {
  revision: string;
  password: boolean;
  code: boolean;
  mail: "deployment" | "off" | "resend" | "smtp";
  from: string;
  host: string;
  security: "starttls" | "tls";
  username: string;
  connectors: Connector[];
}

export interface AuthEditor {
  settings: AuthForm;
  locked: boolean;
  hasKey: boolean;
  callback: string;
  credential: "password" | "code" | "oidc";
}

export interface AuthDraft {
  id: string;
  testMail: boolean;
  tests: string[];
  revoke: boolean;
}
