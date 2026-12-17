export function BrandMark({ className = "size-5" }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 20 20" className={className} aria-hidden="true">
      <rect width="20" height="20" rx="5" className="fill-foreground" />
      <path
        d="M5 12.5h10l-1.6 2.5H6.6z M9.5 4.5v7 M9.5 5.2l3.8 5h-3.8"
        fill="none"
        className="stroke-background"
        strokeWidth="1.4"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}
