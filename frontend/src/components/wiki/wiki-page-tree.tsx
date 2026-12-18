import { useCallback, useMemo, useState } from "react"
import { Link } from "@tanstack/react-router"
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
} from "@dnd-kit/core"
import {
  ChevronRightIcon,
  CopyIcon,
  FilePlusIcon,
  FileTextIcon,
  FolderInputIcon,
  MoreHorizontalIcon,
  PlusIcon,
  StarIcon,
  StarOffIcon,
  Trash2Icon,
} from "lucide-react"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"
import { wikiPageTitle, type WikiSpace, type WikiTreeNode } from "@/lib/wiki"

export type DropPosition = "before" | "after" | "inside"

export interface WikiTreeCallbacks {
  onCreateChild: (spaceId: string, parentId: string | null) => void
  onDuplicate: (pageId: string) => void
  onTrash: (pageId: string) => void
  onMoveDialog: (pageId: string) => void
  onToggleFavorite: (pageId: string, favorite: boolean) => void
  onDropPage: (pageId: string, target: { spaceId: string; parentId: string | null; index?: number }) => void
}

interface DragState {
  pageId: string
  title: string
}

interface DropIndicator {
  targetId: string
  position: DropPosition
}

function TreeRow({
  node,
  depth,
  space,
  activePageId,
  expanded,
  onToggleExpanded,
  favoriteIds,
  dropIndicator,
  dragging,
  callbacks,
}: {
  node: WikiTreeNode
  depth: number
  space: WikiSpace
  activePageId: string | null
  expanded: Set<string>
  onToggleExpanded: (pageId: string, open?: boolean) => void
  favoriteIds: Set<string>
  dropIndicator: DropIndicator | null
  dragging: DragState | null
  callbacks: WikiTreeCallbacks
}) {
  const canEdit = space.role !== "viewer"
  const isOpen = expanded.has(node.id)
  const isActive = node.id === activePageId
  const isFavorite = favoriteIds.has(node.id)
  const draggable = useDraggable({ id: node.id, data: { node }, disabled: !canEdit })
  const droppable = useDroppable({ id: `page:${node.id}`, data: { node }, disabled: !canEdit })
  const indicator = dropIndicator?.targetId === node.id ? dropIndicator.position : null
  const isBeingDragged = dragging?.pageId === node.id

  return (
    <li>
      <div
        ref={(element) => {
          draggable.setNodeRef(element)
          droppable.setNodeRef(element)
        }}
        {...draggable.attributes}
        {...draggable.listeners}
        className={cn(
          "group/row relative flex h-7 items-center gap-0.5 rounded-md pr-1 text-[13px] outline-none",
          isActive ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
          isBeingDragged && "opacity-40",
          indicator === "inside" && "bg-primary/10 ring-1 ring-primary/40"
        )}
        style={{ paddingLeft: depth * 12 + 4 }}
      >
        {indicator === "before" && <span className="pointer-events-none absolute inset-x-1 -top-px h-0.5 rounded bg-primary" />}
        {indicator === "after" && <span className="pointer-events-none absolute inset-x-1 -bottom-px h-0.5 rounded bg-primary" />}

        <button
          type="button"
          aria-label={isOpen ? "Collapse" : "Expand"}
          onClick={(event) => {
            event.stopPropagation()
            onToggleExpanded(node.id)
          }}
          className={cn(
            "flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground/70 hover:bg-muted hover:text-foreground",
            node.children.length === 0 && "opacity-40"
          )}
        >
          <ChevronRightIcon className={cn("size-3.5 transition-transform", isOpen && "rotate-90")} />
        </button>

        <Link
          to="/wiki/$pageId"
          params={{ pageId: node.id }}
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1"
          draggable={false}
        >
          <span className="flex size-4 shrink-0 items-center justify-center text-sm leading-none">
            {node.icon ?? <FileTextIcon className="size-3.5" />}
          </span>
          <span className="truncate">{wikiPageTitle(node)}</span>
        </Link>

        <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover/row:opacity-100 has-[[data-state=open]]:opacity-100">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="Page actions"
                onPointerDown={(event) => event.stopPropagation()}
                className="flex size-5 items-center justify-center rounded hover:bg-muted"
              >
                <MoreHorizontalIcon className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48">
              <DropdownMenuItem onSelect={() => callbacks.onToggleFavorite(node.id, !isFavorite)}>
                {isFavorite ? <StarOffIcon /> : <StarIcon />}
                {isFavorite ? "Remove from Favorites" : "Add to Favorites"}
              </DropdownMenuItem>
              {canEdit && (
                <>
                  <DropdownMenuItem onSelect={() => callbacks.onCreateChild(space.id, node.id)}>
                    <FilePlusIcon />
                    Add Sub-page
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => callbacks.onDuplicate(node.id)}>
                    <CopyIcon />
                    Duplicate
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => callbacks.onMoveDialog(node.id)}>
                    <FolderInputIcon />
                    Move To...
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onSelect={() => callbacks.onTrash(node.id)}>
                    <Trash2Icon />
                    Move to Trash
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          {canEdit && (
            <button
              type="button"
              aria-label="Add sub-page"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation()
                onToggleExpanded(node.id, true)
                callbacks.onCreateChild(space.id, node.id)
              }}
              className="flex size-5 items-center justify-center rounded hover:bg-muted"
            >
              <PlusIcon className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      {isOpen &&
        (node.children.length > 0 ? (
          <ul>
            {node.children.map((child) => (
              <TreeRow
                key={child.id}
                node={child}
                depth={depth + 1}
                space={space}
                activePageId={activePageId}
                expanded={expanded}
                onToggleExpanded={onToggleExpanded}
                favoriteIds={favoriteIds}
                dropIndicator={dropIndicator}
                dragging={dragging}
                callbacks={callbacks}
              />
            ))}
          </ul>
        ) : (
          <p className="py-1 text-[12px] text-muted-foreground/60" style={{ paddingLeft: (depth + 1) * 12 + 26 }}>
            No pages inside
          </p>
        ))}
    </li>
  )
}

function SpaceRootDropZone({ space, children }: { space: WikiSpace; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({
    id: `space:${space.id}`,
    data: { spaceId: space.id },
    disabled: space.role === "viewer",
  })
  return (
    <div
      ref={setNodeRef}
      className={cn("rounded-md", isOver && "bg-primary/5 ring-1 ring-primary/30")}
    >
      {children}
    </div>
  )
}

/** Index of `target` among `siblings` once `movingId` has been taken out. */
function indexWithout(siblings: WikiTreeNode[], movingId: string, targetId: string) {
  return siblings.filter((sibling) => sibling.id !== movingId).findIndex((sibling) => sibling.id === targetId)
}

export function WikiPageTree({
  spaces,
  forest,
  activePageId,
  expanded,
  onToggleExpanded,
  favoriteIds,
  collapsedSpaces,
  renderSpaceHeader,
  callbacks,
}: {
  spaces: WikiSpace[]
  forest: Map<string, WikiTreeNode[]>
  activePageId: string | null
  expanded: Set<string>
  onToggleExpanded: (pageId: string, open?: boolean) => void
  favoriteIds: Set<string>
  collapsedSpaces: Set<string>
  renderSpaceHeader: (space: WikiSpace) => React.ReactNode
  callbacks: WikiTreeCallbacks
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const [dragging, setDragging] = useState<DragState | null>(null)
  const [dropIndicator, setDropIndicator] = useState<DropIndicator | null>(null)

  const nodeById = useMemo(() => {
    const map = new Map<string, WikiTreeNode>()
    const walk = (nodes: WikiTreeNode[]) => {
      for (const node of nodes) {
        map.set(node.id, node)
        walk(node.children)
      }
    }
    for (const roots of forest.values()) walk(roots)
    return map
  }, [forest])

  const isDescendant = useCallback(
    (ancestorId: string, candidateId: string) => {
      let cursor = nodeById.get(candidateId)?.parentId ?? null
      while (cursor) {
        if (cursor === ancestorId) return true
        cursor = nodeById.get(cursor)?.parentId ?? null
      }
      return false
    },
    [nodeById]
  )

  const handleDragStart = (event: DragStartEvent) => {
    const node = event.active.data.current?.node as WikiTreeNode | undefined
    if (node) setDragging({ pageId: node.id, title: wikiPageTitle(node) })
  }

  const handleDragMove = (event: DragMoveEvent) => {
    const over = event.over
    const target = over?.data.current?.node as WikiTreeNode | undefined
    const activator = event.activatorEvent as PointerEvent | MouseEvent | null
    if (!over || !target || !dragging || !activator || typeof activator.clientY !== "number") {
      setDropIndicator(null)
      return
    }
    if (target.id === dragging.pageId || isDescendant(dragging.pageId, target.id)) {
      setDropIndicator(null)
      return
    }
    // Current pointer = where the drag started + how far it has moved.
    const pointerY = activator.clientY + event.delta.y
    const ratio = (pointerY - over.rect.top) / Math.max(over.rect.height, 1)
    const position: DropPosition = ratio < 0.28 ? "before" : ratio > 0.72 ? "after" : "inside"
    setDropIndicator((current) =>
      current?.targetId === target.id && current.position === position ? current : { targetId: target.id, position }
    )
  }

  const handleDragEnd = (event: DragEndEvent) => {
    const movingId = dragging?.pageId
    const indicator = dropIndicator
    setDragging(null)
    setDropIndicator(null)
    if (!movingId || !event.over) return

    const spaceTarget = event.over.data.current?.spaceId as string | undefined
    if (spaceTarget) {
      callbacks.onDropPage(movingId, { spaceId: spaceTarget, parentId: null })
      return
    }

    const target = event.over.data.current?.node as WikiTreeNode | undefined
    if (!target || !indicator || indicator.targetId !== target.id) return

    if (indicator.position === "inside") {
      onToggleExpanded(target.id, true)
      callbacks.onDropPage(movingId, { spaceId: target.spaceId, parentId: target.id })
      return
    }

    const siblings = target.parentId
      ? (nodeById.get(target.parentId)?.children ?? [])
      : (forest.get(target.spaceId) ?? [])
    const index = indexWithout(siblings, movingId, target.id) + (indicator.position === "after" ? 1 : 0)
    callbacks.onDropPage(movingId, { spaceId: target.spaceId, parentId: target.parentId, index })
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragStart={handleDragStart}
      onDragMove={handleDragMove}
      onDragEnd={handleDragEnd}
      onDragCancel={() => {
        setDragging(null)
        setDropIndicator(null)
      }}
    >
      <div className="space-y-3">
        {spaces.map((space) => {
          const roots = forest.get(space.id) ?? []
          const collapsed = collapsedSpaces.has(space.id)
          return (
            <section key={space.id}>
              <SpaceRootDropZone space={space}>{renderSpaceHeader(space)}</SpaceRootDropZone>
              {!collapsed &&
                (roots.length > 0 ? (
                  <ul className="mt-0.5">
                    {roots.map((node) => (
                      <TreeRow
                        key={node.id}
                        node={node}
                        depth={0}
                        space={space}
                        activePageId={activePageId}
                        expanded={expanded}
                        onToggleExpanded={onToggleExpanded}
                        favoriteIds={favoriteIds}
                        dropIndicator={dropIndicator}
                        dragging={dragging}
                        callbacks={callbacks}
                      />
                    ))}
                  </ul>
                ) : (
                  <p className="px-2 py-1 text-[12px] text-muted-foreground/60">
                    {space.role === "viewer" ? "No pages yet" : "No pages yet. Add one with +"}
                  </p>
                ))}
            </section>
          )
        })}
      </div>

      <DragOverlay dropAnimation={null}>
        {dragging && (
          <div className="flex h-7 items-center gap-1.5 rounded-md border bg-popover px-2 text-[13px] shadow-md">
            <FileTextIcon className="size-3.5 text-muted-foreground" />
            <span className="max-w-48 truncate">{dragging.title}</span>
          </div>
        )}
      </DragOverlay>
    </DndContext>
  )
}
