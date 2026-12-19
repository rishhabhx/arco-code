/** someone's picture, or their initials on a tint when they have none. */
import { initials } from "../../lib/account.ts"
import { cn } from "../../ui/cn.ts"

export function Avatar({
  me,
  className,
}: {
  me: { name?: string | null; email?: string | null; image?: string | null }
  className?: string
}) {
  if (me.image)
    return (
      <img
        src={me.image}
        alt=""
        referrerPolicy="no-referrer"
        className={cn("size-7 shrink-0 rounded-full object-cover", className)}
      />
    )
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/15 text-[11px] font-semibold text-primary",
        className,
      )}
    >
      {initials(me)}
    </span>
  )
}
