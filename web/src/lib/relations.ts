import type { InfraGraph, MapEdge } from "./types";

export interface Relation {
  otherId: string;
  text: string;
}

/** Plain-language sentence for one end of a relation, so meaning never relies on color. */
function sentence(kind: MapEdge["kind"], outgoing: boolean, other: string, otherKind: string): string {
  switch (kind) {
    case "routes":
      return outgoing ? `Routed to ${other}` : `Uses IP ${other}`;
    case "hosts":
      return outgoing ? `Hosts ${other}` : `Hosted on ${other}`;
    case "attached":
      return outgoing ? `Attached to ${other}` : `Volume ${other} attached`;
    case "backs_up":
      return outgoing ? `Copy of ${other}` : `Has a copy, ${other}`;
    case "member":
      return otherKind === "vrack" ? `In vRack ${other}` : `Has member ${other}`;
  }
}

export function relationsByNode(graph: InfraGraph): Map<string, Relation[]> {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out = new Map<string, Relation[]>();
  const add = (id: string, r: Relation) => {
    const list = out.get(id);
    if (list) list.push(r);
    else out.set(id, [r]);
  };
  for (const e of graph.edges) {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b) continue;
    add(a.id, { otherId: b.id, text: sentence(e.kind, true, b.label, b.kind) });
    add(b.id, { otherId: a.id, text: sentence(e.kind, false, a.label, a.kind) });
  }
  return out;
}
