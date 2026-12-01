// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/Sidebar.pointer.ts
// One press on a row or its Settle button, followed until it ends: a click
// until it travels `distance` pixels, then a drag (or a sweep) that ends on
// release and is cancelled by Escape, the window losing focus, hiding or
// resizing. After a drag, the click its release makes is swallowed. T3's
// sensor without dnd-kit: the list lays rows out itself.

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface GestureOptions {
  readonly event: PointerEvent;
  readonly distance: number;
  /** The press became a drag, at its first point. */
  readonly onStart: (point: Point) => void;
  readonly onMove: (point: Point) => void;
  /** Released after it became a drag. */
  readonly onEnd: (point: Point) => void;
  /** Ended without a drop: cancelled, or a press that stayed a click. */
  readonly onCancel: () => void;
}

/** Whether a press starts a gesture: the primary pointer's main button. */
export const startsGesture = (event: { isPrimary: boolean; button: number }) =>
  event.isPrimary && event.button === 0;

export class PointerGesture {
  private phase: "pending" | "dragging" | "finished" = "pending";
  private readonly document: Document;
  private readonly window: Window;
  private last: Point;

  constructor(private readonly options: GestureOptions) {
    const { event } = options;
    const target = event.target instanceof Node ? event.target : null;
    this.document = target?.ownerDocument ?? document;
    this.window = this.document.defaultView ?? window;
    this.last = { x: event.clientX, y: event.clientY };
    this.document.addEventListener("pointermove", this.move, { passive: false, capture: true });
    this.document.addEventListener("pointerup", this.end, { capture: true });
    this.document.addEventListener("pointercancel", this.pointerCancel, { capture: true });
    this.document.addEventListener("keydown", this.keydown, { capture: true });
    this.document.addEventListener("visibilitychange", this.visibilityChange);
    this.window.addEventListener("blur", this.cancel);
    this.window.addEventListener("pagehide", this.cancel);
    this.window.addEventListener("resize", this.cancel);
    this.document.addEventListener("dragstart", this.preventDefault);
    this.document.addEventListener("contextmenu", this.contextMenu);
  }

  get dragging() {
    return this.phase === "dragging";
  }

  private preventDefault = (event: Event) => event.preventDefault();
  /** A finger held opened a menu: it drags nothing under it. */
  private contextMenu = (event: Event) => {
    event.preventDefault();
    if (this.phase === "pending" && this.options.event.pointerType === "touch") this.finish(false);
  };
  private clearClickSuppression = () => {
    this.document.removeEventListener("click", this.suppressClick, { capture: true });
    this.document.removeEventListener("pointerdown", this.clearClickSuppression, { capture: true });
  };
  private suppressClick = (event: Event) => {
    event.stopPropagation();
    this.clearClickSuppression();
  };
  private clearSelection = () => this.document.getSelection()?.removeAllRanges();

  private move = (event: PointerEvent) => {
    if (this.phase === "finished" || event.pointerId !== this.options.event.pointerId) return;
    const point = { x: event.clientX, y: event.clientY };
    this.last = point;
    // Desktop may report buttons=0 before pointerup: a pending press is
    // released like pointerup so its click lands; a drag drops.
    if ((event.buttons & 1) === 0) {
      if (this.phase === "pending") return this.finish(false);
      this.options.onEnd(point);
      return this.finish(false);
    }
    if (this.phase === "pending") {
      const { clientX, clientY } = this.options.event;
      if (Math.hypot(point.x - clientX, point.y - clientY) <= this.options.distance) return;
      this.phase = "dragging";
      this.document.addEventListener("click", this.suppressClick, { capture: true });
      this.document.addEventListener("selectionchange", this.clearSelection);
      this.clearSelection();
      this.options.onStart({ x: clientX, y: clientY });
    }
    if (event.cancelable) event.preventDefault();
    this.options.onMove(point);
  };

  private end = (event: PointerEvent) => {
    if (event.pointerId !== this.options.event.pointerId) return;
    if (this.phase === "dragging") this.options.onEnd({ x: event.clientX, y: event.clientY });
    this.finish(false);
  };
  private pointerCancel = (event: PointerEvent) => {
    if (event.pointerId === this.options.event.pointerId) this.cancel();
  };
  private keydown = (event: KeyboardEvent) => {
    if (event.code === "Escape" || event.key === "Escape") {
      // Escape ends the drag alone, not the list's own Escape too.
      if (this.phase === "dragging") event.stopPropagation();
      this.cancel();
    }
  };
  private visibilityChange = () => {
    if (this.document.hidden) this.cancel();
  };
  cancel = () => this.finish(true);

  /** The latest point the pointer reached. */
  get point() {
    return this.last;
  }

  private finish(cancelled: boolean) {
    if (this.phase === "finished") return;
    const aborted = this.phase === "pending";
    this.phase = "finished";
    this.document.removeEventListener("pointermove", this.move, { capture: true });
    this.document.removeEventListener("pointerup", this.end, { capture: true });
    this.document.removeEventListener("pointercancel", this.pointerCancel, { capture: true });
    this.document.removeEventListener("keydown", this.keydown, { capture: true });
    this.document.removeEventListener("visibilitychange", this.visibilityChange);
    this.window.removeEventListener("blur", this.cancel);
    this.window.removeEventListener("pagehide", this.cancel);
    this.window.removeEventListener("resize", this.cancel);
    this.document.removeEventListener("dragstart", this.preventDefault);
    this.document.removeEventListener("contextmenu", this.contextMenu);
    this.document.removeEventListener("selectionchange", this.clearSelection);
    // Swallow the click a drag's release makes; a fresh press clears it,
    // in case the release landed outside the document.
    if (!aborted || cancelled) {
      this.document.addEventListener("click", this.suppressClick, { capture: true });
      this.document.addEventListener("pointerdown", this.clearClickSuppression, { capture: true });
    }
    if (aborted || cancelled) this.options.onCancel();
  }
}
