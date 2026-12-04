import { invoke } from "@tauri-apps/api/core";

export interface OrganiseMove {
  id: number;
  fromPath: string;
  toPath: string;
}

interface MoveIssue {
  path: string;
  error: string;
}

export interface OrganisePreview {
  moves: OrganiseMove[];
  issues: MoveIssue[];
}

export interface OrganiseResult {
  moved: OrganiseMove[];
  issues: MoveIssue[];
}

export function previewOrganiseMoves(
  template: string,
): Promise<OrganisePreview> {
  return invoke("preview_organise_moves", { template });
}
