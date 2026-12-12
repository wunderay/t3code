import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";

export function DeviceChoice<K extends string>({
  label,
  options,
  selected,
  onSelect,
  disabled,
}: {
  label: string;
  options: ReadonlyArray<readonly [K, string]>;
  selected: K | undefined;
  onSelect: (key: K) => void;
  disabled: boolean;
}) {
  const row = (
    <ListRowLayout
      label={label}
      disabled={disabled}
      detail={options.find(([id]) => id === selected)?.[1]}
      icon="chevron.down"
    />
  );
  return disabled ? (
    row
  ) : (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
      actions={options.map(([id, title]) => ({ id, title, state: id === selected ? "on" : "off" }))}
      onPressAction={({ nativeEvent }) => {
        const choice = options.find(([id]) => id === nativeEvent.event);
        if (choice) onSelect(choice[0]);
      }}
    >
      {row}
    </Menu>
  );
}
