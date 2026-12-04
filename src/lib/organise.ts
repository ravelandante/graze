import { invoke } from "@tauri-apps/api/core";
import type { RecordingDetails } from "@types";

export interface OrganiseMove {
  id: number;
  fromPath: string;
  toPath: string;
}

interface MoveIssue {
  path: string;
  error: string;
  toPath?: string;
}

export interface OrganiseTarget {
  id: number;
  previous?: Pick<RecordingDetails, "title" | "location" | "mic">;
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
