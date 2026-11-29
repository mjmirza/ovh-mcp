export type { InfraGraph, MapNode, MapEdge, NodeKind, Flag, Finding } from "../../../src/map/types";

export interface Meta {
  mode: "live" | "demo";
  /** The map never writes; changes go through your assistant with a price shown first. */
  readOnly: true;
  allowBilled: boolean;
}

export interface WorkspaceSummary {
  name: string;
  accounts: number;
  projects: number;
}
