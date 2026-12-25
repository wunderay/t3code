import type { StaticScreenProps } from "@react-navigation/native";
import type { TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef, ScopedProjectRef } from "@t3tools/contracts/environment";
import { AddProjectDestinationScreen } from "./AddProjectScreen";

type AddProjectDestinationRouteParams = {
  readonly environmentId?: string | string[];
  readonly source?: string | string[];
  readonly remoteUrl?: string | string[];
  readonly repositoryTitle?: string | string[];
  readonly repositoryName?: string | string[];
  readonly prompt?: string | string[];
  readonly copyFrom?: ScopedProjectRef;
  readonly subdirectory?: string;
  readonly handoff?: ScopedThreadRef & { readonly turnItemId?: TurnItemId };
};

export function AddProjectDestinationRoute({
  route,
}: StaticScreenProps<AddProjectDestinationRouteParams | undefined>) {
  const { environmentId, copyFrom, remoteUrl } = route.params ?? {};
  return (
    <AddProjectDestinationScreen
      key={JSON.stringify([environmentId, copyFrom, remoteUrl])}
      {...(route.params ?? {})}
    />
  );
}
