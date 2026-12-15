import type { Field } from "./types";

export interface TableGrant {
  tableId: string;
  fieldIds: string[];
  recordIds: number[] | "all";
}

export function readable(field: Field) {
  return !field.options.ai && ["text", "longText", "number", "date", "checkbox", "email", "url", "phone"].includes(field.type);
}
