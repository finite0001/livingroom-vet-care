import { getAvatarColor, getInitial } from "@/hub/lib/avatar-colors";
import { cn } from "@/lib/utils";

interface BrandAvatarProps {
  name: string;
  className?: string;
}

/** A client's initial on a color. Nothing about the client is sent anywhere to draw it. */
export function BrandAvatar({ name, className }: BrandAvatarProps) {
  return (
    <div className={cn("flex items-center justify-center rounded-full overflow-hidden", getAvatarColor(name), className)}>
      <span>{getInitial(name.split(" ")[0] || name)}</span>
    </div>
  );
}
