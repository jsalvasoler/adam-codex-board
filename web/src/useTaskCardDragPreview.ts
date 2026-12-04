import { useEffect, useState, type DragEvent } from "react";

interface TaskCardDragPreviewOptions {
  tasks: readonly { id: string }[];
  draggedTaskId: string | null;
  isDropTarget: boolean;
}

export function useTaskCardDragPreview({
  tasks,
  draggedTaskId,
  isDropTarget,
}: TaskCardDragPreviewOptions) {
  const [dropBeforeTaskId, setDropBeforeTaskId] = useState<string | null | undefined>();
  const lastCard = tasks.filter(task => task.id !== draggedTaskId).at(-1);

  useEffect(() => {
    if (!isDropTarget || !draggedTaskId) setDropBeforeTaskId(undefined);
  }, [draggedTaskId, isDropTarget]);

  function findDropBefore(container: HTMLElement, clientY: number): string | null {
    const cards = Array.from(container.querySelectorAll<HTMLElement>("[data-task-id]"))
      .filter((card) => card.dataset.taskId !== draggedTaskId);
    return cards.find((card) => clientY < card.getBoundingClientRect().top + card.offsetHeight / 2)
      ?.dataset.taskId ?? null;
  }

  function clearDropPreview() {
    setDropBeforeTaskId(undefined);
  }

  function updateDropPreview(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDropBeforeTaskId(findDropBefore(event.currentTarget, event.clientY));
  }

  function leaveDropPreview(event: DragEvent<HTMLElement>) {
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
      clearDropPreview();
    }
  }

  function dropMarker(taskId: string): "before" | "after" | undefined {
    if (!draggedTaskId || !isDropTarget) return;
    if (dropBeforeTaskId === taskId) return "before";
    if (dropBeforeTaskId === null && lastCard?.id === taskId) return "after";
  }

  return { findDropBefore, clearDropPreview, updateDropPreview, leaveDropPreview, dropMarker };
}
