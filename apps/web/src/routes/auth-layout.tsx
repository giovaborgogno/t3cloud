import type { ReactNode } from "react";
import { BrandMark } from "../components/brand.tsx";

export function AuthLayout({ title, description, children }: { readonly title: ReactNode; readonly description?: ReactNode; readonly children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center px-5 pt-[14vh] pb-16">
      <div className="w-full max-w-[360px]">
        <div className="mb-7 flex flex-col items-center gap-4 text-center">
          <BrandMark className="size-8" />
          <div className="grid gap-1">
            <h1 className="text-lg font-semibold tracking-[-0.01em]">{title}</h1>
            {description ? <p className="text-[13px] text-muted-foreground">{description}</p> : null}
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}
