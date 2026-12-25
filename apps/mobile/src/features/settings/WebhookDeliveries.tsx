import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { webhookDeliveryLabel } from "@t3tools/client-runtime/scheduled-task-webhook";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ScheduledTask,
  ScheduledTaskWebhookDeliverySummary,
} from "@t3tools/contracts/scheduledTask";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";

type Params = {
  readonly environmentId: EnvironmentId;
  readonly taskId: ScheduledTask["id"];
  readonly title: string;
  readonly deliveryId?: ScheduledTaskWebhookDeliverySummary["id"];
};

function Summary({ item }: { readonly item: ScheduledTaskWebhookDeliverySummary }) {
  const gt = useGT();
  const m = useMessages();
  return (
    <>
      <Text className="font-t3-medium">
        {webhookDeliveryLabel(item, m)} · {item.method}
      </Text>
      <Text className="text-sm text-foreground-muted">
        {new Date(item.receivedAt).toLocaleString()}
      </Text>
      {item.error && (
        <Text selectable className="text-sm">
          {item.error}
        </Text>
      )}
      {item.missingFields.length > 0 && (
        <Text className="text-sm">{gt`Empty placeholders: ${{ fields: item.missingFields.join(", ") }}`}</Text>
      )}
    </>
  );
}

function Block({ title, value }: { readonly title: string; readonly value: string }) {
  const gt = useGT();
  return (
    <View className="gap-1">
      <Text className="font-t3-medium">{title}</Text>
      <Text selectable className="rounded-lg bg-subtle p-3 font-mono text-sm">
        {value || gt`(empty)`}
      </Text>
    </View>
  );
}

export function WebhookDeliveries({ route }: StaticScreenProps<Params>) {
  const { environmentId, taskId: id, deliveryId, title } = route.params;
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const list = useEnvironmentQuery(
    deliveryId === undefined
      ? serverEnvironment.scheduledTaskWebhookDeliveries({
          environmentId,
          input: { id, acceptAnyOutcome: true },
        })
      : null,
  );
  const detail = useEnvironmentQuery(
    deliveryId === undefined
      ? null
      : serverEnvironment.scheduledTaskWebhookDelivery({
          environmentId,
          input: { id, deliveryId, acceptAnyOutcome: true },
        }),
  );
  const item = detail.data?.delivery;
  const query = deliveryId === undefined ? list : detail;
  return (
    <View className="flex-1 bg-screen">
      <AppBar title={gt`Deliveries`} onBack={() => navigation.goBack()} />
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-3 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        <View className="flex-row items-center gap-2">
          <Text className="flex-1 font-t3-medium">{title}</Text>
          <Button
            label={gt`Refresh`}
            size="compact"
            loading={query.isPending}
            onPress={query.refresh}
          />
        </View>
        {query.error ? <Text className="text-danger-foreground">{query.error}</Text> : null}
        {item ? (
          <>
            <Summary item={item} />
            {item.signatureVerified && <Text>{gt`Signature verified`}</Text>}
            <Block
              title={item.pendingWindow ? gt`Scheduled run` : gt`Prompt sent to the agent`}
              value={
                item.renderedPrompt ??
                (item.pendingWindow
                  ? gt`Run scheduled when the window closes; no run started yet.`
                  : gt`No run was started for this request.`)
              }
            />
            <Block
              title={gt`Headers`}
              value={Object.entries(item.headers)
                .map(([name, value]) => `${name}: ${value}`)
                .join("\n")}
            />
            {item.query ? <Block title={gt`Query`} value={item.query} /> : null}
            <Block title={item.bodyTruncated ? gt`Body (truncated)` : gt`Body`} value={item.body} />
          </>
        ) : null}
        {list.data?.deliveries.length === 0 && <Text>{gt`No requests yet.`}</Text>}
        {list.data?.deliveries.map((delivery) => (
          <Pressable
            accessibilityRole="button"
            key={delivery.id}
            className="gap-1 border-t border-border-subtle py-3 active:opacity-60"
            onPress={() =>
              navigation.dispatch(
                StackActions.push("WebhookDeliveries", {
                  ...route.params,
                  deliveryId: delivery.id,
                }),
              )
            }
          >
            <Summary item={delivery} />
          </Pressable>
        ))}
      </ScreenScrollView>
    </View>
  );
}
