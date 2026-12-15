import { AI_LIMITS } from "../../shared/ai";
import type { AttachmentStore } from "../attachments";
import type { ModelImage } from "./providers";

export async function readImages(store: AttachmentStore, baseId: string, files: { key: string; type: string }[]): Promise<ModelImage[]> {
  const out: ModelImage[] = [];
  for (const file of files) {
    if (!file.key.startsWith(`${baseId}/`) || file.key.split("/").some(p => !p || p === "." || p === "..")) continue;
    const obj = await store.get(file.key);
    if (!obj) continue;
    // Cell sizes come from the client. Check the stored size before buffering.
    if (obj.size > AI_LIMITS.imageBytes) {
      await obj.body.cancel();
      continue;
    }
    const bytes = new Uint8Array(await new Response(obj.body).arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    out.push({ type: file.type, data: btoa(bin) });
  }
  return out;
}
