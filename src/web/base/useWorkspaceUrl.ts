import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";

/** Normalize committed route selections, never the in-flight browser location. */
export function useWorkspaceUrl({ baseId, tableParam, viewParam, tableId, viewId, dashboardId, dashboardExists, automations }: {
  baseId: string;
  tableParam?: string;
  viewParam?: string;
  tableId?: string;
  viewId?: string;
  dashboardId?: string;
  dashboardExists: boolean;
  automations?: boolean;
}) {
  const navigate = useNavigate();
  useEffect(() => {
    if (automations) return;
    if (dashboardId) {
      if (!dashboardExists) void navigate({ to: "/base/$baseId", params: { baseId }, replace: true });
      return;
    }
    if (!tableId || !viewId || (tableParam === tableId && viewParam === viewId)) return;
    // location.pathname can already point to the next route while this workspace
    // still renders the previous matches. Comparing it here would undo navigation.
    void navigate({
      to: "/base/$baseId/$tableId/$viewId",
      params: { baseId, tableId, viewId },
      search: prev => prev,
      replace: true,
    });
  }, [baseId, tableParam, viewParam, tableId, viewId, dashboardId, dashboardExists, automations, navigate]);
}
