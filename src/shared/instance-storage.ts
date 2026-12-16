export interface StorageEditor {
  locked: boolean;
  hasKey: boolean;
  credential: "password" | "code" | "oidc";
  revision: string;
  settings: { endpoint: string; bucket: string; region: string } | null;
}
