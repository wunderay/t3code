import { RegistryContext } from "@effect/atom-react";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import type { ConnectionRouteKind } from "@t3tools/client-runtime/connection";
import {
  type FleetEnvironmentNode,
  type FleetNode,
  type FleetRouteState,
  fleetSummary,
} from "@t3tools/client-runtime/environments-map";
import type { PeerLinkHealth } from "@t3tools/client-runtime/state/peerLinks";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { n, part, plural, useGT, useMessages } from "gt-react-native";
import { useCallback, useContext, useEffect, useEffectEvent, useState } from "react";
import { AppState, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { cn } from "../../lib/cn";
import { peerLinkEnvironment, useEnvironmentsMap } from "../../state/peerLinks";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useAtomCommand } from "../../state/use-atom-command";
import { LINK_ACCESS_CHOICES } from "../threads/LinkRequestCard";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { ROUTE_ICONS } from "./EnvironmentRoutesSection";
import { type FleetTreeMachine, fleetTree } from "./environmentsMapTree";

type GT = ReturnType<typeof useGT>;

/** A machine with more links than this lists the rest behind "Show all". */
const LINKS_SHOWN = 8;

function routeKindLabel(kind: ConnectionRouteKind, gt: GT): string {
  switch (kind) {
    case "relay":
      return "T3 Connect";
    case "loopback":
      return gt`This device`;
    case "lan":
      return "LAN";
    case "tailnet":
      return "Tailscale";
    case "vpn":
      return "VPN";
    case "ssh":
      return "SSH";
    case "public":
      return gt({ context: "kind of network route: a public internet address" })`Public`;
  }
}

function routeStateLabel(state: FleetRouteState, gt: GT): string {
  switch (state) {
    case "in-use":
      return gt`In use`;
    case "standby":
      return gt({ context: "a network route that is saved but not carrying traffic" })`Standby`;
    case "trying":
      return gt`Connecting`;
    case "down":
      return gt`Not connected`;
    case "idle":
      return gt`Not in use`;
    case "refused":
      return gt`Sign-in refused`;
    case "offered":
      return gt`Not added`;
  }
}

function healthLabel(health: PeerLinkHealth, gt: GT): string {
  switch (health.kind) {
    case "expired":
      return gt({ context: "status of a link between two machines" })`Expired`;
    case "unreachable":
      return gt`Not answering`;
    case "failing":
      return gt({ context: "status of a link between two machines" })`Failing`;
    case "reachable":
      return health.expiresInDays === null
        ? gt`Reachable`
        : gt`${plural(
            { days: health.expiresInDays },
            {
              one: part`Expires in ${{ days: health.expiresInDays }} day`,
              other: part`Expires in ${{ days: health.expiresInDays }} days`,
            },
          )}`;
  }
}

function connectionStateText(node: FleetEnvironmentNode, gt: GT): string {
  if (!node.enabled && node.phase !== "unsupported") {
    return gt({ context: "environment switched off" })`Off`;
  }
  switch (node.phase) {
    case "connected":
      return gt`Connected`;
    case "connecting":
      return gt`Connecting…`;
    case "reconnecting":
      return gt`Reconnecting…`;
    case "unsupported":
      return gt`Client not supported`;
    case "error":
      return gt`Connection failed`;
    case "offline":
      return gt`Offline`;
    case "available":
      return gt`Not connected`;
  }
}

/** How the machine is reached, then what is known of the links it holds. */
function machineStatusText(machine: FleetTreeMachine, gt: GT): string {
  const { node } = machine;
  if (node.phase !== "connected") return connectionStateText(node, gt);
  switch (node.outgoing) {
    case "loading":
      return gt`Loading links…`;
    case "error":
      return gt`Links could not be loaded`;
    case "off":
      return gt`Linked environments is off`;
    case "unknown":
      return gt`Links not readable from here`;
    case "loaded":
      return gt`${plural(
        { count: machine.links.length },
        {
          "=0": "No links out",
          one: part`${n} link out`,
          other: part`${n} links out`,
        },
      )}`;
  }
}

function connectAvailabilityText(
  availability: Extract<FleetNode, { kind: "connect" }>["availability"],
  gt: GT,
): string {
  switch (availability) {
    case "online":
      return gt`Relay online`;
    case "offline":
      return gt`Relay offline`;
    case "checking":
      return gt`Checking relay status…`;
    case "error":
      return gt`Relay status unavailable`;
  }
}

export function SettingsEnvironmentsMapRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const registry = useContext(RegistryContext);
  const { graph, hosts, discovery } = useEnvironmentsMap(gt`This device`, m);
  const refreshDiscovery = useAtomCommand(relayEnvironmentDiscovery.refresh, {
    reportFailure: false,
  });
  const discoverIfUnasked = useEffectEvent(() => {
    if (!discovery.listed && !discovery.refreshing) void refreshDiscovery();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one T3 Connect listing when the map opens, as web's map asks on mount
  useEffect(() => {
    discoverIfUnasked();
  }, []);
  const hostsKey = hosts.join("\n");
  // Links made from another client are not pushed, so showing the map and returning to the app
  // ask again. Listing probes every linked machine: too costly for a timer.
  useFocusEffect(
    useCallback(() => {
      const askAgain = () => {
        for (const environmentId of hostsKey === "" ? [] : hostsKey.split("\n")) {
          const list = peerLinkEnvironment.list({
            environmentId: EnvironmentId.make(environmentId),
            input: {},
          });
          if (!registry.get(list).waiting) registry.refresh(list);
        }
      };
      askAgain();
      const subscription = AppState.addEventListener("change", (state) => {
        if (state === "active") askAgain();
      });
      return () => subscription.remove();
    }, [hostsKey, registry]),
  );
  const tree = fleetTree(graph);
  const summary = fleetSummary(graph);
  const { machines } = summary;
  const openEnvironment = (environmentId: EnvironmentId) =>
    navigation.navigate("SettingsEnvironmentDetail", { environmentId });

  return (
    <SettingsScreen title={gt`Environments map`}>
      <ScrollView
        alwaysBounceVertical
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <Text textRole="footnote" className="px-2 text-foreground-muted">
          {summary.loading
            ? gt`Loading links…`
            : summary.links !== null
              ? gt`${plural(
                  { machines },
                  {
                    one: part`${n} machine`,
                    other: part`${n} machines`,
                  },
                )}, ${plural(
                  { links: summary.links },
                  {
                    "=0": "no links",
                    one: part`${n} link`,
                    other: part`${n} links`,
                  },
                )}`
              : gt`${plural(
                  { machines },
                  {
                    one: part`${n} machine`,
                    other: part`${n} machines`,
                  },
                )}`}
        </Text>
        {tree.machines.map((machine) => (
          <MachineSection
            key={machine.node.id}
            machine={machine}
            onOpenEnvironment={openEnvironment}
          />
        ))}
        {tree.notAdded.length > 0 ? (
          <SettingsSection title={gt`Not added`}>
            {tree.notAdded.map((node, index) => (
              <View key={node.id} className={cn(index > 0 && "border-t border-border-subtle")}>
                <ListRowLayout
                  icon="cloud"
                  label={node.label}
                  description={connectAvailabilityText(node.availability, gt)}
                />
              </View>
            ))}
          </SettingsSection>
        ) : null}
      </ScrollView>
    </SettingsScreen>
  );
}

/** One machine: the routes from this device that reach it, then the machines it links to. */
function MachineSection(props: {
  readonly machine: FleetTreeMachine;
  readonly onOpenEnvironment: (environmentId: EnvironmentId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [showAll, setShowAll] = useState(false);
  const { node, routes, links } = props.machine;
  const shown = showAll ? links : links.slice(0, LINKS_SHOWN);
  return (
    <SettingsSection>
      <ListRow
        leading={
          node.machine === null ? undefined : (
            <EnvironmentMachineSymbol
              kind={node.machine}
              size={22}
              tintColorClassName="accent-icon"
            />
          )
        }
        icon={node.machine === null ? "server.rack" : undefined}
        label={node.label}
        description={machineStatusText(props.machine, gt)}
        onPress={() => props.onOpenEnvironment(node.environmentId)}
      />
      {routes.map((route) => (
        <View key={route.id} className="border-t border-border-subtle pl-6">
          <ListRowLayout
            icon={ROUTE_ICONS[route.routeKind]}
            label={route.routeLabel ?? routeKindLabel(route.routeKind, gt)}
            detail={routeStateLabel(route.state, gt)}
          />
        </View>
      ))}
      {shown.map(({ edge, target, twoWay }) => {
        const access = LINK_ACCESS_CHOICES.find((choice) => choice.access === edge.link.access);
        const content = {
          icon: twoWay ? ("arrow.left.arrow.right" as const) : ("arrow.right" as const),
          label: target.label,
          description: `${access === undefined ? edge.link.access : m(access.label)}, ${healthLabel(edge.health, gt)}`,
        };
        return (
          <View key={edge.id} className="border-t border-border-subtle pl-6">
            {target.kind === "environment" ? (
              <ListRow {...content} onPress={() => props.onOpenEnvironment(target.environmentId)} />
            ) : (
              <ListRowLayout {...content} />
            )}
          </View>
        );
      })}
      {links.length > LINKS_SHOWN ? (
        <View className="border-t border-border-subtle pl-6">
          <ListRow
            label={showAll ? gt`Show less` : gt`Show all`}
            onPress={() => setShowAll(!showAll)}
          />
        </View>
      ) : null}
    </SettingsSection>
  );
}
