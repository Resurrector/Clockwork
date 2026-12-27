import type { ComponentPropsWithoutRef, ElementType } from "react";

type GlassCardProps<T extends ElementType> = {
  as?: T;
  className?: string;
} & ComponentPropsWithoutRef<T>;

export function GlassCard<T extends ElementType = "div">({
  as,
  className,
  ...props
}: GlassCardProps<T>) {
  const Component = as ?? "div";
  return (
    <Component
      className={["glass-card", className].filter(Boolean).join(" ")}
      {...props}
    />
  );
}
