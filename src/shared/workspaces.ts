import type { Role } from "./types";

export interface WorkspaceInfo {
  id: string;
  name: string;
  role: Role;
}

export interface BaseRow {
  restricted?: boolean;
  id: string;
  name: string;
  color: string;
  created_at: number;
}
