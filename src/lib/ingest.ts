import { invoke } from "@tauri-apps/api/core";

export interface ImportPreview {
  newCount: number;
  skippedCount: number;
  revision: string;
}

export function previewImport(
  source: string,
  template: string,
): Promise<ImportPreview> {
  return invoke("preview_import", { source, template });
}
