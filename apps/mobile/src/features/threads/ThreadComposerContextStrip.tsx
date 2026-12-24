import { useMessages } from "gt-react-native";
import { View } from "react-native";

import { ComposerInlineControl } from "../../components/ComposerToolbar";
import { resolveNewTaskWorkspaceLabel } from "./new-task-context-presentation";
import { NewTaskWorkspaceIcon } from "./NewTaskWorkspaceIcon";

/** The checkout and branch a started thread runs in, where the new-thread controls were. */
export function ThreadComposerContextStrip(props: {
  readonly branch: string | null;
  readonly worktreePath: string | null;
}) {
  const m = useMessages();
  if (props.branch === null && props.worktreePath === null) return null;
  const workspaceLabel = resolveNewTaskWorkspaceLabel(
    { workspaceMode: "local", worktreePath: props.worktreePath },
    m,
  );
  return (
    <View className="flex-row items-center gap-x-1 px-2 pb-1">
      <ComposerInlineControl
        static
        label={workspaceLabel}
        maxWidth="50%"
        renderIcon={(size) => (
          <NewTaskWorkspaceIcon
            workspaceMode="local"
            worktreePath={props.worktreePath}
            size={size}
          />
        )}
        showChevron={false}
      />
      {props.branch === null ? null : (
        <ComposerInlineControl
          static
          icon="arrow.triangle.branch"
          label={props.branch}
          labelEllipsizeMode="middle"
          maxWidth="50%"
          showChevron={false}
        />
      )}
    </View>
  );
}
