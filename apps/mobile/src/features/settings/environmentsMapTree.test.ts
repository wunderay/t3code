import {
  buildFleetGraph,
  type FleetEnvironmentInput,
} from "@t3tools/client-runtime/environments-map";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { fleetTree } from "./environmentsMapTree";

const now = DateTime.makeUnsafe("2026-12-18T12:00:00.000Z");
const id = (value: string) => EnvironmentId.make(value);

const link = (target: string, overrides: Partial<PeerLinkSummary> = {}): PeerLinkSummary => ({
  environmentId: id(target),
  label: target,
  urls: [`https://${target}.example.ts.net`],
  access: "approval-required",
  linkedAt: DateTime.makeUnsafe("2026-11-01T00:00:00.000Z"),
  expiresAt: DateTime.makeUnsafe("2027-06-01T00:00:00.000Z"),
  lastReachedAt: null,
  lastError: null,
  status: "reachable",
  ...overrides,
});

const environment = (
  name: string,
  links: ReadonlyArray<PeerLinkSummary>,
  overrides: Partial<FleetEnvironmentInput> = {},
): FleetEnvironmentInput => ({
  environmentId: id(name),
  label: name,
  machine: "server",
  phase: "connected",
  enabled: true,
  routes: [
    { id: "relay", kind: "relay" },
    { id: "tailnet", kind: "tailnet" },
  ],
  activeRouteId: "tailnet",
  refusedRouteIds: [],
  offersLinks: true,
  canWriteAccess: true,
  hasLinkAddress: true,
  outgoing: { state: "loaded", links },
  ...overrides,
});

describe("fleetTree", () => {
  it("puts each machine under this device with its routes, and the machines it links to", () => {
    const graph = buildFleetGraph({
      clientLabel: "This device",
      environments: [
        environment("laptop", [
          link("vm-b"),
          link("desk"),
          link("vm-a", { status: "expired" }),
          link("desk-ro", { access: "read-only" }),
        ]),
        environment("desk", [link("laptop")]),
      ],
      connectMachines: [
        { environmentId: id("studio"), label: "studio", machine: null, availability: "online" },
      ],
      now,
    });
    const tree = fleetTree(graph);

    expect(
      tree.machines.map((machine) => ({
        name: machine.node.label,
        routes: machine.routes.map((route) => `${route.routeKind}:${route.state}`),
        links: machine.links.map(
          (entry) => `${entry.target.label}${entry.twoWay ? " (two-way)" : ""}`,
        ),
      })),
    ).toEqual([
      {
        name: "laptop",
        routes: ["relay:standby", "tailnet:in-use"],
        // The expired link comes first; a machine known only through links is still named.
        links: ["vm-a", "desk (two-way)", "desk-ro", "vm-b"],
      },
      { name: "desk", routes: ["relay:standby", "tailnet:in-use"], links: ["laptop (two-way)"] },
    ]);
    expect(tree.notAdded.map((machine) => machine.label)).toEqual(["studio"]);
  });

  it("keeps two links at different access one-way each", () => {
    const tree = fleetTree(
      buildFleetGraph({
        clientLabel: "This device",
        environments: [
          environment("laptop", [link("desk")]),
          environment("desk", [link("laptop", { access: "read-only" })]),
        ],
        now,
      }),
    );
    expect(tree.machines.flatMap((machine) => machine.links.map((entry) => entry.twoWay))).toEqual([
      false,
      false,
    ]);
  });

  it("lists a machine whose links are unknown with no links rather than leaving it out", () => {
    const tree = fleetTree(
      buildFleetGraph({
        clientLabel: "This device",
        environments: [
          environment("away", [], { phase: "offline", outgoing: { state: "unknown" } }),
        ],
        now,
      }),
    );
    expect(tree.machines.map((machine) => [machine.node.outgoing, machine.links.length])).toEqual([
      ["unknown", 0],
    ]);
  });
});
