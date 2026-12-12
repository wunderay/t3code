import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";

interface FieldProps {
  readonly label: string;
  readonly value: string | null;
  readonly disabled: boolean;
  readonly description?: string | undefined;
  readonly validate?: ((text: string) => string | null) | undefined;
  readonly range?: readonly [number, number];
  readonly onSave: (value: string) => void;
}

export function SettingField(props: FieldProps) {
  return <FieldEditor key={JSON.stringify(props.value)} {...props} />;
}

function FieldEditor({ label, value, disabled, description, range, validate, onSave }: FieldProps) {
  const gt = useGT();
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? value ?? "";
  const trimmed = text.trim();
  const error = validate?.(trimmed);
  const valid =
    !range || (/^\d+$/.test(trimmed) && Number(trimmed) >= range[0] && Number(trimmed) <= range[1]);
  return (
    <View className="gap-2 px-4 py-3">
      <Text className="text-base text-foreground">{label}</Text>
      {description ? <Text className="text-sm text-foreground-muted">{description}</Text> : null}
      <AppTextInput
        accessibilityLabel={label}
        editable={!disabled}
        value={text}
        onChangeText={setDraft}
        keyboardType={range ? "number-pad" : "default"}
        multiline={!range}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder={value === null ? gt`Mixed` : ""}
        className="rounded-xl bg-background px-3 py-2 text-base text-foreground"
      />
      {error ? <Text className="text-sm text-danger-foreground">{error}</Text> : null}
      {range && !valid ? (
        <Text className="text-sm text-foreground-muted">
          {range[0]} – {range[1]}
        </Text>
      ) : null}
      <Button
        tone="secondary"
        label={gt`Save`}
        disabled={disabled || Boolean(error) || !valid || draft === null || trimmed === value}
        onPress={() => onSave(trimmed)}
      />
    </View>
  );
}
