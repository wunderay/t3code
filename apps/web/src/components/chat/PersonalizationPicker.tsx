import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export function StylePicker({
  label,
  value,
  options,
  change,
}: {
  label: string;
  value: string;
  options: ReadonlyArray<{ id: string; name: string }>;
  change: (id: string) => void;
}) {
  return (
    <Select
      value={value}
      onValueChange={(v) => {
        if (v !== null) change(v);
      }}
    >
      <SelectTrigger size="sm" className="w-full sm:w-48" aria-label={label} title={label}>
        <SelectValue>{options.find((o) => o.id === value)?.name}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {options.map((o) => (
          <SelectItem value={o.id} key={o.id}>
            {o.name}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
