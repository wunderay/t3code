import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { EmptyState } from "../../components/ui/EmptyState";
import { openSettings } from "../settings/settings-navigation";

export function AddEnvironmentEmptyState(props: { readonly detail: string }) {
  const navigation = useNavigation();
  const gt = useGT();
  return (
    <EmptyState
      variant="plain"
      title={gt`No environment connected`}
      detail={props.detail}
      actionLabel={gt`Add environment`}
      onAction={() => openSettings(navigation, "SettingsEnvironmentNew")}
    />
  );
}
