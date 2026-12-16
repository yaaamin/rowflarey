import type { Role } from "./types";

export interface WorkspaceInfo {
  id: string;
  name: string;
  role: Role;
  temporary?: boolean;
}

export interface BaseRow {
  restricted?: boolean;
  reader?: boolean;
  id: string;
  name: string;
  color: string;
  created_at: number;
}
