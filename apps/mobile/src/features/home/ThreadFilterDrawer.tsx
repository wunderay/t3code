import { useGT } from "gt-react-native";
import { useMemo, useState, type ReactNode } from "react";
import { View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { SettingsSection } from "../settings/components/SettingsSection";
import type {
  HomeListFilterMenuEnvironment,
  HomeListFilterMenuProject,
} from "./home-list-filter-menu";
import { createDrawerPan, ThreadDrawer } from "./ThreadDrawer";

export function ThreadFilterDrawer(props: {
  readonly environments: readonly HomeListFilterMenuEnvironment[];
  readonly projects: readonly HomeListFilterMenuProject[];
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly selectedProjectKey: string | null;
  readonly onEnvironmentChange: (id: EnvironmentId | null) => void;
  readonly onProjectChange: (key: string | null) => void;
  readonly enabled: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  // Rows claim horizontal motion at 8 pt. The list handles the remaining rightward swipes.
  const enabled = props.enabled && props.environments.length > 0;
  const swipe = useMemo(
    () =>
      createDrawerPan()
        .enabled(enabled)
        .activeOffsetX(28)
        .failOffsetY([-16, 16])
        .onEnd((event) => {
          if (event.translationX > 68 || event.velocityX > 600) setOpen(true);
        }),
    [enabled],
  );
  const selectProject = (key: string | null) => {
    props.onProjectChange(key);
    setOpen(false);
  };
  return (
    <>
      <GestureDetector gesture={swipe}>
        <View collapsable={false} className="flex-1">
          {props.children}
        </View>
      </GestureDetector>
      {open ? (
        <ThreadDrawer title={gt`Filters`} onClose={() => setOpen(false)}>
          <SettingsSection title={gt`Environments`}>
            <ListChoiceRow
              label={gt`All environments`}
              selected={props.selectedEnvironmentId === null}
              onPress={() => props.onEnvironmentChange(null)}
            />
            {props.environments.map((environment) => (
              <ListChoiceRow
                key={environment.environmentId}
                label={environment.label}
                separated
                selected={props.selectedEnvironmentId === environment.environmentId}
                onPress={() => props.onEnvironmentChange(environment.environmentId)}
              />
            ))}
          </SettingsSection>
          <SettingsSection title={gt`Projects`}>
            <ListChoiceRow
              label={gt`All projects`}
              selected={props.selectedProjectKey === null}
              onPress={() => selectProject(null)}
            />
            {props.projects.map((project) => (
              <ListChoiceRow
                key={project.key}
                label={project.label}
                separated
                selected={props.selectedProjectKey === project.key}
                onPress={() => selectProject(project.key)}
              />
            ))}
          </SettingsSection>
        </ThreadDrawer>
      ) : null}
    </>
  );
}
