import { RegistryContext } from "@effect/atom-react";
import type { AccessClientSession } from "@t3tools/client-runtime/environment-access";
import { AuthSettingsWriteScope, AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  managedCapabilityDenial,
  type ManagedPolicySummary,
} from "@t3tools/contracts/managedPolicy";
import type * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { serverEnvironment } from "../../state/server";
import { SettingsSyncMemberSwitch } from "./SettingsSyncMemberSwitch";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { render } from "../../../test/render";
import { CreatePairingLink, PairingLinkListRow } from "./AuthorizedClientsSettings";

const localId = EnvironmentId.make("local");
const serviceId = EnvironmentId.make("service");

const state = vi.hoisted(() => ({
  primaryEnvironmentId: null as string | null,
  policiesAtom: null as unknown,
  createPairingCredential: vi.fn(),
  setMember: vi.fn(),
}));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: (() => state.primaryEnvironmentId) as never,
}));
vi.mock(import("../../state/server"), async (original) => {
  const [actual, Atom] = await Promise.all([original(), import("effect/reactivity/Atom")]);
  const policiesAtom = Atom.make<ReadonlyMap<string, ManagedPolicySummary>>(new Map());
  state.policiesAtom = policiesAtom;
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      setSettingsSyncMember: {
        ...actual.serverEnvironment.setSettingsSyncMember,
        permissionAtom: Atom.family((environmentId: EnvironmentId | null) =>
          Atom.make(environmentId === localId),
        ),
      },
      configValueAtom: Atom.family((environmentId: EnvironmentId) =>
        Atom.make((get) => {
          const managedPolicy = get(policiesAtom).get(environmentId);
          return managedPolicy === undefined ? undefined : { managedPolicy };
        }),
      ) as never,
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) =>
    command === serverEnvironment.setSettingsSyncMember
      ? state.setMember
      : state.createPairingCredential) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: (() => true) as never,
}));

const remoteClientsOff: ManagedPolicySummary = {
  organization: "Example Corp",
  lockedSettings: [],
  limits: { clients: ["desktop"] },
};

function setup(policies: ReadonlyArray<readonly [EnvironmentId, ManagedPolicySummary]>) {
  state.primaryEnvironmentId = localId;
  appAtomRegistry.set(
    state.policiesAtom as Atom.Writable<ReadonlyMap<string, ManagedPolicySummary>>,
    new Map(policies),
  );
}

const renderHeader = (environmentId: EnvironmentId) =>
  render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <CreatePairingLink
        environmentId={environmentId}
        onPairingLinkCreated={() => {}}
        delegatableScopes={[]}
      />
    </RegistryContext.Provider>,
  );

describe("CreatePairingLink", () => {
  const denial = managedCapabilityDenial(remoteClientsOff, "remoteClients")!;

  it("follows the selected service's policy, not the primary's", async () => {
    setup([[serviceId, remoteClientsOff]]);
    await using screen = await renderHeader(serviceId);

    await expect.element(screen.getByRole("group", { name: denial })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Create link" })).toBeDisabled();
  });

  it("creates the link when Enter is pressed in the client label field", async () => {
    setup([]);
    state.createPairingCredential.mockReset();
    state.createPairingCredential.mockReturnValue(new Promise(() => {}));
    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <CreatePairingLink
          environmentId={localId}
          onPairingLinkCreated={() => {}}
          delegatableScopes={[...AuthStandardClientScopes]}
        />
      </RegistryContext.Provider>,
    );
    await screen.getByRole("button", { name: "Create link" }).click();
    const label = screen.getByPlaceholder("e.g. Living room iPad");
    await expect.element(label).toHaveFocus();
    await userEvent.keyboard("iPad{Enter}");

    await vi.waitFor(() => expect(state.createPairingCredential).toHaveBeenCalledTimes(1));
    expect(state.createPairingCredential).toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ label: "iPad" }) }),
    );
  });
});

describe("PairingLinkListRow", () => {
  const pairingLink = {
    id: "link-1",
    scopes: [...AuthStandardClientScopes],
    subject: "subject",
    createdAt: "2026-01-01T00:00:00.000Z",
    // Far enough out that the row never expires mid-test.
    expiresAt: "2999-01-01T00:00:00.000Z",
  };

  const row = (options: { endpointUrl: string | null; shareOpen: boolean }) => (
    <PairingLinkListRow
      environmentId={localId}
      servedByEnvironment={false}
      endpointUrl={options.endpointUrl}
      endpoints={[]}
      defaultEndpointKey={null}
      canEnableNetworkAccess={false}
      pairingLink={pairingLink}
      credential="PAIRCODE"
      defaultShareOpen={options.shareOpen}
      revokingPairingLinkId={null}
      onRevoke={() => {}}
      canRevoke
    />
  );
  const renderRow = (options: { endpointUrl: string | null; shareOpen: boolean }) =>
    render(row(options));

  it("confirms a copied pairing code on the button", async () => {
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await using screen = await renderRow({ endpointUrl: null, shareOpen: false });

    await screen.getByRole("button", { name: "Copy code" }).click();

    await expect.element(screen.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(write).toHaveBeenCalledWith("PAIRCODE");
  });

  it("confirms only the button whose value was copied", async () => {
    using _write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await using screen = await renderRow({
      endpointUrl: "http://192.168.1.5:3773",
      shareOpen: true,
    });

    await screen.getByRole("button", { name: "Copy link" }).click();

    await expect.element(screen.getByRole("button", { name: "Copied" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Copy code only" })).toBeVisible();
  });

  it("opens the share panel once a mounted row becomes the new link and copies without the Clipboard API", async () => {
    using _write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValue(new DOMException("Denied", "NotAllowedError"));
    using execCommand = vi.spyOn(document, "execCommand").mockReturnValue(true);
    const options = { endpointUrl: "http://192.168.1.5:3773", shareOpen: false };
    await using screen = await renderRow(options);
    await expect.element(screen.getByRole("button", { name: "Copy link" })).not.toBeInTheDocument();

    await screen.rerender(row({ ...options, shareOpen: true }));
    await screen.getByRole("button", { name: "Copy link" }).click();

    await expect.element(screen.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(execCommand).toHaveBeenCalledWith("copy");
  });
});

const issuedAt = "2026-01-01T00:00:00.000Z";
const clientSession: AccessClientSession = {
  sessionId: AuthSessionId.make("client"),
  subject: "client",
  scopes: [AuthSettingsWriteScope],
  method: "bearer-access-token",
  client: { label: "Browser", deviceType: "desktop" },
  issuedAt,
  expiresAt: "2027-01-01T00:00:00.000Z",
  lastConnectedAt: null,
  connected: false,
  current: false,
};
const viewer: AccessClientSession = {
  ...clientSession,
  sessionId: AuthSessionId.make("viewer"),
  current: true,
  subject: "desktop-bootstrap",
};

it("identifies separate sessions of a device and adds the selected one to settings sync", async () => {
  const later = { ...clientSession, sessionId: AuthSessionId.make("later") };
  const props = { environmentId: localId, viewer };
  await using screen = await render(
    <>
      <SettingsSyncMemberSwitch {...props} clientSession={clientSession} pairedAt="Jan 1" />
      <SettingsSyncMemberSwitch {...props} clientSession={later} pairedAt="Jan 2" />
    </>,
  );
  const toggle = screen.getByRole("switch", { name: /Include in my settings sync.*Jan 2/ });
  await expect.element(toggle).not.toBeChecked();
  await toggle.click();
  expect(state.setMember).toHaveBeenCalledExactlyOnceWith({
    environmentId: localId,
    input: { sessionId: later.sessionId, included: true },
  });
});

it("hides membership controls from nonmembers and read-only sessions", async () => {
  const props = { environmentId: localId, viewer, clientSession };
  await using screen = await render(
    <>
      <SettingsSyncMemberSwitch {...props} viewer={{ ...viewer, subject: "client" }} />
      <SettingsSyncMemberSwitch {...props} environmentId={serviceId} />
      <SettingsSyncMemberSwitch {...props} clientSession={{ ...clientSession, scopes: [] }} />
    </>,
  );
  await expect.element(screen.getByRole("switch")).not.toBeInTheDocument();
});

it("keeps default members and the current session in sync", async () => {
  const props = { environmentId: localId, viewer };
  await using screen = await render(
    <>
      <SettingsSyncMemberSwitch {...props} clientSession={viewer} pairedAt="Jan 1" />
      <SettingsSyncMemberSwitch
        {...props}
        clientSession={{ ...clientSession, subject: "cloud-connect" }}
        pairedAt="Jan 2"
      />
    </>,
  );
  for (const name of [/Jan 1/, /Jan 2/]) {
    const toggle = screen.getByRole("switch", { name });
    await expect.element(toggle).toBeChecked();
    await expect.element(toggle).toBeDisabled();
  }
});
