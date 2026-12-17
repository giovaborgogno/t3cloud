import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { cn } from "../../lib/cn.ts";

export function Switch({
  checked,
  onCheckedChange,
  disabled,
  className,
  id,
  "aria-label": ariaLabel,
}: {
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly id?: string;
  readonly "aria-label"?: string;
}) {
  return (
    <BaseSwitch.Root
      id={id}
      aria-label={ariaLabel}
      checked={checked}
      disabled={disabled}
      onCheckedChange={(next) => onCheckedChange(next)}
      className={cn(
        "relative inline-flex h-[18px] w-[30px] shrink-0 cursor-pointer items-center rounded-full bg-subtle p-[2px] shadow-[inset_0_0_0_1px_var(--border)] outline-none transition-[background-color] duration-150 ease-out before:absolute before:-inset-2 before:content-[''] focus-visible:ring-2 focus-visible:ring-ring/60 data-checked:bg-primary data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className,
      )}
    >
      <BaseSwitch.Thumb className="block size-[14px] rounded-full bg-white shadow-[0_1px_2px_oklch(0_0_0/0.25)] transition-transform duration-150 ease-[cubic-bezier(0.2,0,0,1)] data-checked:translate-x-[12px]" />
    </BaseSwitch.Root>
  );
}
