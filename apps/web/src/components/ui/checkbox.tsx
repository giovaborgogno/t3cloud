import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { Check } from "lucide-react";
import { cn } from "../../lib/cn.ts";

export function Checkbox({
  checked,
  onCheckedChange,
  id,
  className,
}: {
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
  readonly id?: string;
  readonly className?: string;
}) {
  return (
    <BaseCheckbox.Root
      id={id}
      checked={checked}
      onCheckedChange={(next) => onCheckedChange(next)}
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input bg-surface outline-none transition-[background-color,border-color] duration-150 focus-visible:ring-2 focus-visible:ring-ring/60 data-checked:border-primary data-checked:bg-primary",
        className,
      )}
    >
      <BaseCheckbox.Indicator className="text-primary-foreground">
        <Check className="size-3" strokeWidth={3} />
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  );
}
