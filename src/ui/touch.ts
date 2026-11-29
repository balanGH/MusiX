/**
 * Touch-first input detection.
 *
 * "Touch" here means the primary input cannot hover — a phone or tablet. A
 * laptop with a touchscreen still reports `hover: hover` for its trackpad and
 * keeps the desktop behaviour (double-click to play, hover-revealed actions).
 *
 * Must match the `touch:` Tailwind variant in tailwind.config.js.
 */

export const TOUCH_QUERY = '(hover: none)';

/** Read at event time rather than cached, so docking a tablet to a keyboard/trackpad is respected. */
export function isTouchPrimary(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(TOUCH_QUERY).matches
    : false;
}

/**
 * True when a click landed on (or inside) its own interactive control, so a
 * row-level "tap to play" handler must leave it alone.
 */
export function isInteractiveTarget(target: EventTarget | null, container: Element): boolean {
  if (!(target instanceof Element)) return false;
  const interactive = target.closest('button, a, input, select, textarea, [role="menu"], [role="menuitem"]');
  return interactive !== null && interactive !== container && container.contains(interactive);
}

// ---------------------------------------------------------------------------
// Swipe down to dismiss
// ---------------------------------------------------------------------------

/** Pull distance that counts as a dismiss, in CSS pixels. */
const SWIPE_DISMISS_PX = 110;
/** Movement before a drag is treated as a vertical pull rather than a tap. */
const SWIPE_SLOP_PX = 12;

interface SwipeState {
  startX: number;
  startY: number;
  dy: number;
  /** Committed to a vertical pull (as opposed to a tap or a horizontal move). */
  pulling: boolean;
}

/**
 * Touch handlers that let a full-screen sheet be pulled down to close, the
 * way every phone's own player sheet closes.
 *
 * `root` is moved with the finger and snaps back if the pull is too short.
 * The handlers go on the parts of the sheet that do not scroll (the header,
 * the artwork); `scroller`, if given, blocks the gesture while that container
 * is scrolled away from the top, so the pull never fights a scroll.
 *
 * Plain touch events rather than pointer events on purpose: a mouse has a
 * close button, and a drag with it should keep selecting text.
 */
export function swipeDownHandlers(
  root: React.RefObject<HTMLElement>,
  onDismiss: () => void,
  scroller?: React.RefObject<HTMLElement>,
): {
  onTouchStart(event: React.TouchEvent): void;
  onTouchMove(event: React.TouchEvent): void;
  onTouchEnd(): void;
  onTouchCancel(): void;
} {
  let state: SwipeState | null = null;

  const settle = (dismiss: boolean) => {
    const element = root.current;
    if (!element) {
      if (dismiss) onDismiss();
      return;
    }
    element.style.transition = dismiss ? 'transform 160ms ease-in' : 'transform 200ms ease-out';
    element.style.transform = dismiss ? 'translateY(100%)' : '';
    if (!dismiss) return;
    const done = () => {
      element.removeEventListener('transitionend', done);
      element.style.transition = '';
      element.style.transform = '';
      onDismiss();
    };
    element.addEventListener('transitionend', done);
    // A transition that never ends (reduced motion makes it instant, and some
    // browsers skip the event then) must still close the sheet.
    setTimeout(done, 220);
  };

  return {
    onTouchStart(event) {
      const touch = event.touches[0];
      if (!touch || event.touches.length > 1) {
        state = null;
        return;
      }
      if (scroller?.current && scroller.current.scrollTop > 0) {
        state = null;
        return;
      }
      state = { startX: touch.clientX, startY: touch.clientY, dy: 0, pulling: false };
    },
    onTouchMove(event) {
      const touch = event.touches[0];
      if (!state || !touch) return;
      const dx = touch.clientX - state.startX;
      const dy = touch.clientY - state.startY;
      if (!state.pulling) {
        if (dy > SWIPE_SLOP_PX && dy > Math.abs(dx)) state.pulling = true;
        else if (Math.abs(dx) > SWIPE_SLOP_PX || dy < -SWIPE_SLOP_PX) state = null;
        return;
      }
      state.dy = Math.max(0, dy);
      const element = root.current;
      if (element) {
        element.style.transition = 'none';
        element.style.transform = `translateY(${state.dy}px)`;
      }
    },
    onTouchEnd() {
      const current = state;
      state = null;
      if (!current?.pulling) return;
      settle(current.dy > SWIPE_DISMISS_PX);
    },
    onTouchCancel() {
      state = null;
      settle(false);
    },
  };
}
