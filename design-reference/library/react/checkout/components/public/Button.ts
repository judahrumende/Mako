import { cn } from "@/helpers/classname-helper";
export function getButtonClassName({
  className,
}: {
  variant: "primary";
  className: string;
}) {
  return cn(
    "inline-flex items-center gap-2 rounded-full bg-white text-black py-2 text-sm font-medium cursor-pointer shadow-sm",
    className,
  );
}
