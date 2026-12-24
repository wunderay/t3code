import type { StaticScreenProps } from "@react-navigation/native";
import {
  AddProjectLocalFolderScreen,
  AddTrackedFolderScreen,
  type TrackedFolderTarget,
  type WorkspaceFolderTarget,
} from "./AddProjectScreen";

type AddProjectLocalRouteParams = {
  readonly environmentId?: string | string[];
};

export function AddProjectLocalRoute({
  route,
}: StaticScreenProps<AddProjectLocalRouteParams | undefined>) {
  return <AddProjectLocalFolderScreen {...(route.params ?? {})} />;
}

export function ThreadWorkspaceFolderRoute({ route }: StaticScreenProps<WorkspaceFolderTarget>) {
  return <AddProjectLocalFolderScreen workspace={route.params} />;
}

export function AddTrackedFolderRoute({ route }: StaticScreenProps<TrackedFolderTarget>) {
  return <AddTrackedFolderScreen project={route.params} />;
}
