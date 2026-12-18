import { useGT } from "gt-react";
import { SpeechIcon } from "lucide-react";
import { choice, scopeKey, usePersonalization } from "../../lib/personalization";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export function StylePicker({
  label,
  value,
  options,
  change,
  compact = false,
  display,
}: {
  label: string;
  value: string;
  options: ReadonlyArray<{ id: string; name: string }>;
  change: (id: string) => void;
  compact?: boolean;
  display?: string;
}) {
  return (
    <Select
      value={value}
      onValueChange={(v) => {
        if (v !== null) change(v);
      }}
    >
      <SelectTrigger
        size="sm"
        className={compact ? "max-w-32 shrink-0" : "w-full sm:w-48"}
        aria-label={label}
        title={display ?? label}
      >
        {compact ? <SpeechIcon className="size-3.5" /> : null}
        <SelectValue>{display ?? options.find((o) => o.id === value)?.name}</SelectValue>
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

export function PersonalizationPicker({
  environment,
  thread,
  driver,
}: {
  environment: string;
  thread: string;
  driver: string;
}) {
  const gt = useGT();
  const [p, set] = usePersonalization();
  if (!p.enabled || p.providers[driver]?.profile === "off") return null;
  const key = scopeKey(environment, thread);
  const active = choice(p, driver, key);
  return (
    <StylePicker
      compact
      label={gt`Thread personality`}
      value={p.threads[key] || "default"}
      display={
        active === "off"
          ? gt`Off`
          : p.profiles.find((item) => item.id === active)?.name || gt`Default`
      }
      options={[
        { id: "default", name: gt`Use default` },
        { id: "off", name: gt`Off` },
        ...p.profiles,
      ]}
      change={(id) =>
        set((prev) => {
          const threads = { ...prev.threads };
          if (id === "default") delete threads[key];
          else threads[key] = id;
          return { ...prev, threads };
        })
      }
    />
  );
}
