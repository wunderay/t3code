import {
  type FleetEnvironmentNode,
  type FleetGraph,
  type FleetLinkEdge,
  type FleetNode,
  type FleetRouteEdge,
  fleetTwoWayLinks,
  isLinkEdge,
  isRouteEdge,
  linkTroubleRank,
} from "@t3tools/client-runtime/environments-map";

export interface FleetTreeLink {
  readonly edge: FleetLinkEdge;
  readonly target: FleetNode;
  /** The target links back at the same access: web's map draws the two as one line. */
  readonly twoWay: boolean;
}

export interface FleetTreeMachine {
  readonly node: FleetEnvironmentNode;
  readonly routes: ReadonlyArray<FleetRouteEdge>;
  /** Worst health first, then by name. */
  readonly links: ReadonlyArray<FleetTreeLink>;
}

export interface FleetTree {
  readonly machines: ReadonlyArray<FleetTreeMachine>;
  /** On the user's T3 Connect account but not saved on this device. */
  readonly notAdded: ReadonlyArray<Extract<FleetNode, { kind: "connect" }>>;
}

/**
 * The map as a tree for a phone: this device, each saved machine with the routes that reach
 * it, and the machines each one links to. Every edge of the graph appears once.
 */
export function fleetTree(graph: FleetGraph): FleetTree {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const links = graph.edges.filter(isLinkEdge);
  const twoWay = fleetTwoWayLinks(graph);
  const machines = graph.nodes.flatMap((node): FleetTreeMachine[] => {
    if (node.kind !== "environment") return [];
    const out = links.flatMap((edge): FleetTreeLink[] => {
      const target = byId.get(edge.to);
      if (edge.from !== node.id || target === undefined) return [];
      return [{ edge, target, twoWay: twoWay.has(edge.id) }];
    });
    out.sort(
      (left, right) =>
        linkTroubleRank(left.edge.health) - linkTroubleRank(right.edge.health) ||
        left.target.label.localeCompare(right.target.label),
    );
    return [
      {
        node,
        routes: graph.edges.filter(isRouteEdge).filter((edge) => edge.to === node.id),
        links: out,
      },
    ];
  });
  return {
    machines,
    notAdded: graph.nodes.filter(
      (node): node is Extract<FleetNode, { kind: "connect" }> => node.kind === "connect",
    ),
  };
}
