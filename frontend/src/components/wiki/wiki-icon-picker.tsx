import { useState } from "react"
import { EmojiPicker as Frimousse } from "frimousse"

import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

/** Emoji picker for page and space icons, with a "Remove" action. */
export function WikiIconPicker({
  children,
  onSelect,
  onRemove,
  disabled,
  align = "start",
}: {
  children: React.ReactNode
  onSelect: (emoji: string) => void
  onRemove?: () => void
  disabled?: boolean
  align?: "start" | "center" | "end"
}) {
  const [open, setOpen] = useState(false)

  if (disabled) return <>{children}</>

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align={align} className="w-auto p-0">
        <Frimousse.Root
          onEmojiSelect={({ emoji }) => {
            onSelect(emoji)
            setOpen(false)
          }}
          className="isolate flex h-[340px] w-[310px] flex-col bg-popover"
        >
          <div className="flex items-center gap-2 px-2 pt-2">
            <Frimousse.Search
              placeholder="Search emoji..."
              className="z-10 min-w-0 flex-1 appearance-none rounded-md border border-input bg-transparent px-2.5 py-1.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
            />
            {onRemove && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  onRemove()
                  setOpen(false)
                }}
              >
                Remove
              </Button>
            )}
          </div>
          <Frimousse.Viewport className="relative flex-1 outline-none">
            <Frimousse.Loading className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
              Loading...
            </Frimousse.Loading>
            <Frimousse.Empty className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
              No emoji found.
            </Frimousse.Empty>
            <Frimousse.List
              className="pb-1.5 select-none"
              components={{
                CategoryHeader: ({ category, ...props }) => (
                  <div className="bg-popover px-3 pt-3 pb-1.5 text-xs font-medium text-muted-foreground" {...props}>
                    {category.label}
                  </div>
                ),
                Row: ({ children: row, ...props }) => (
                  <div className="scroll-my-1.5 px-1.5" {...props}>
                    {row}
                  </div>
                ),
                Emoji: ({ emoji, ...props }) => (
                  <button
                    className="flex size-8 items-center justify-center rounded-md text-lg data-[active]:bg-muted"
                    {...props}
                  >
                    {emoji.emoji}
                  </button>
                ),
              }}
            />
          </Frimousse.Viewport>
        </Frimousse.Root>
      </PopoverContent>
    </Popover>
  )
}
