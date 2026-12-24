import { StackActions, useNavigation } from "@react-navigation/native";

import { useOpenThreadInspector } from "../threads/thread-inspector-navigation";

/** Opens an environment's localhost page on this device: in the inspector pane where there is one.
 * `replace` swaps out the calling sheet instead of stacking the preview above it. */
export function useOpenLocalPreview() {
  const navigation = useNavigation();
  const openInspector = useOpenThreadInspector();
  return (
    source: { readonly environmentId: string; readonly threadId: string },
    url: string,
    options?: { readonly replace?: boolean },
  ) => {
    if (openInspector(source, { type: "localPreview", ...source, url })) return;
    const params = { environmentId: source.environmentId, url };
    if (options?.replace) navigation.dispatch(StackActions.replace("ThreadLocalPreview", params));
    else navigation.navigate("ThreadLocalPreview", params);
  };
}
