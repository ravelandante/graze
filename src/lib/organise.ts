import { invoke } from "@tauri-apps/api/core";
import type { Recording } from "@types";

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

// The fields a path can use that an edit or a pin can change.
export const NAME_FIELDS = [
  "title",
  "location",
  "mic",
  "region",
  "country",
] as const;
type NameField = (typeof NAME_FIELDS)[number];

export interface OrganiseTarget {
  id: number;
  previous?: Pick<Recording, NameField>;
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
