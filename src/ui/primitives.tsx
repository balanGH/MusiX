/**
 * Design-system primitives.
 *
 * Small on purpose: MusiX needs a consistent button, a consistent slider and a
 * consistent empty state, not a component library. Every one of these is
 * keyboard-reachable and carries a real accessible name, because half the
 * controls in a music player are icon-only (spec §39).
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { clamp } from '@core/utils';
import { isTouchPrimary } from './touch';

function cx(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(' ');
}

export { cx };

// ---------------------------------------------------------------------------
// Button
// ---------------------------------------------------------------------------

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-accent-fg hover:bg-accent-hover active:brightness-95 shadow-sm',
  secondary:
    'bg-surface text-text border border-line hover:bg-surface-hover active:bg-surface-active',
  ghost: 'text-muted hover:text-text hover:bg-surface-hover',
  danger: 'bg-danger/12 text-danger border border-danger/35 hover:bg-danger/20',
};

const SIZES: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-xs gap-1.5 rounded-lg',
  md: 'h-10 px-4 text-sm gap-2 rounded-xl',
  lg: 'h-12 px-6 text-base gap-2.5 rounded-xl',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', loading, icon, className, children, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={rest.type ?? 'button'}
      disabled={disabled || loading}
      className={cx(
        'inline-flex select-none items-center justify-center font-medium transition',
        'disabled:cursor-not-allowed disabled:opacity-50',
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      {...rest}
    >
      {loading ? <Spinner size={size === 'sm' ? 12 : 14} /> : icon}
      {children}
    </button>
  );
});

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Required: an icon-only control with no label is invisible to a screen reader. */
  label: string;
  size?: number;
  variant?: 'ghost' | 'solid' | 'accent';
  active?: boolean;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, size = 36, variant = 'ghost', active, className, children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active === undefined ? undefined : active}
      style={{ width: size, height: size }}
      className={cx(
        'inline-flex shrink-0 items-center justify-center rounded-full transition',
        'disabled:cursor-not-allowed disabled:opacity-40',
        variant === 'ghost' && 'text-muted hover:bg-surface-hover hover:text-text',
        variant === 'solid' && 'bg-surface text-text hover:bg-surface-hover',
        variant === 'accent' && 'bg-accent text-accent-fg hover:bg-accent-hover',
        active && variant === 'ghost' && 'text-accent',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
});

// ---------------------------------------------------------------------------
// Slider
// ---------------------------------------------------------------------------

export interface SliderProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'> {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  label: string;
  /** Hide the thumb until hover — used for the seek bar. */
  ghost?: boolean;
  onValueChange(value: number): void;
  /** Fired once when a drag ends, for expensive commits like seeking. */
  onCommit?(value: number): void;
}

export function Slider({
  value,
  min = 0,
  max = 1,
  step = 0.001,
  label,
  ghost,
  onValueChange,
  onCommit,
  className,
  ...rest
}: SliderProps) {
  const fill = max > min ? ((clamp(value, min, max) - min) / (max - min)) * 100 : 0;
  // Guards against committing twice for one gesture, since both `pointerup`
  // and `lostpointercapture` normally fire at the end of a drag.
  const committed = useRef(false);

  /**
   * End of an interaction.
   *
   * `lostpointercapture` is the reliable signal, not `pointerup`: a range input
   * takes implicit pointer capture, so releasing the pointer anywhere — very
   * common when a drag drifts off the control — fires capture loss but not a
   * `pointerup` on the input. Listening only for `pointerup` left the caller
   * mid-drag forever: the seek bar froze at the dropped position and the seek
   * itself never happened.
   */
  const commit = (event: { currentTarget: HTMLInputElement }) => {
    if (!onCommit || committed.current) return;
    committed.current = true;
    onCommit(Number.parseFloat(event.currentTarget.value));
  };

  return (
    <input
      type="range"
      aria-label={label}
      value={value}
      min={min}
      max={max}
      step={step}
      // `--mx-fill` drives the track gradient; see styles/tokens.css.
      style={{ ['--mx-fill' as string]: `${fill}%` }}
      className={cx('mx-range', ghost && 'mx-range-ghost', className)}
      onChange={(event) => onValueChange(Number.parseFloat(event.target.value))}
      onPointerDown={() => {
        committed.current = false;
      }}
      onPointerUp={commit}
      onLostPointerCapture={commit}
      onKeyDown={() => {
        committed.current = false;
      }}
      onKeyUp={commit}
      {...rest}
    />
  );
}

// ---------------------------------------------------------------------------
// Feedback
// ---------------------------------------------------------------------------

export function Spinner({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={cx('animate-spin', className)}
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.22" strokeWidth="3" />
      <path
        d="M21 12a9 9 0 0 0-9-9"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}

export interface ProgressBarProps {
  /** 0–1. */
  value: number;
  label?: string;
  className?: string;
  tone?: 'accent' | 'ok' | 'warn' | 'danger';
}

export function ProgressBar({ value, label, className, tone = 'accent' }: ProgressBarProps) {
  const percent = Math.round(clamp(value, 0, 1) * 100);
  const fill =
    tone === 'ok'
      ? 'bg-ok'
      : tone === 'warn'
        ? 'bg-warn'
        : tone === 'danger'
          ? 'bg-danger'
          : 'bg-accent';
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cx('h-1.5 w-full overflow-hidden rounded-full bg-line', className)}
    >
      <div className={cx('h-full rounded-full transition-[width]', fill)} style={{ width: `${percent}%` }} />
    </div>
  );
}

export function Chip({
  children,
  tone = 'neutral',
  className,
}: {
  children: ReactNode;
  tone?: 'neutral' | 'accent' | 'ok' | 'warn' | 'danger';
  className?: string;
}) {
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-2xs font-medium uppercase tracking-wide',
        tone === 'neutral' && 'bg-surface-hover text-muted',
        tone === 'accent' && 'bg-accent/15 text-accent',
        tone === 'ok' && 'bg-ok/15 text-ok',
        tone === 'warn' && 'bg-warn/15 text-warn',
        tone === 'danger' && 'bg-danger/15 text-danger',
        className,
      )}
    >
      {children}
    </span>
  );
}

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  body?: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, body, action, className }: EmptyStateProps) {
  return (
    <div className={cx('flex flex-col items-center justify-center px-6 py-16 text-center', className)}>
      {icon && <div className="mb-4 text-subtle">{icon}</div>}
      <h3 className="text-base font-semibold text-text">{title}</h3>
      {body && <p className="mt-1.5 max-w-md text-sm text-muted">{body}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/**
 * A page whose data could not be read, with a way to try again. The same
 * wording everywhere, so a failed read never passes for an empty library.
 */
export function LoadFailed({
  what,
  onRetry,
  className,
}: {
  /** What failed to load, e.g. "your albums". */
  what: string;
  onRetry(): void;
  className?: string;
}) {
  return (
    <EmptyState
      className={className}
      icon={
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m21.73 18-8-14a2 2 0 0 0-3.46 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
          <path d="M12 9v4" />
          <path d="M12 17h.01" />
        </svg>
      }
      title={`Couldn’t load ${what}`}
      body="Something went wrong reading your library on this device. Your music files are not affected."
      action={
        <Button variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      }
    />
  );
}

/** Neutral placeholder while a list or grid loads. */
export function Skeleton({ className }: { className?: string }) {
  return <div className={cx('animate-pulse rounded-md bg-surface-hover', className)} />;
}

// ---------------------------------------------------------------------------
// Toggle
// ---------------------------------------------------------------------------

export interface ToggleProps {
  checked: boolean;
  onChange(checked: boolean): void;
  label: string;
  description?: string;
  disabled?: boolean;
}

export function Toggle({ checked, onChange, label, description, disabled }: ToggleProps) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-6 py-3">
      <div className="min-w-0">
        <label htmlFor={id} className="block text-sm font-medium text-text">
          {label}
        </label>
        {description && <p className="mt-0.5 text-xs leading-relaxed text-muted">{description}</p>}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx(
          'relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition disabled:opacity-40',
          checked ? 'bg-accent' : 'bg-line-strong',
        )}
      >
        <span
          className={cx(
            'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-[left]',
            checked ? 'left-[22px]' : 'left-0.5',
          )}
        />
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Select
// ---------------------------------------------------------------------------

export interface SelectProps<T extends string> {
  value: T;
  options: { value: T; label: string }[];
  onChange(value: T): void;
  label: string;
  className?: string;
}

export function Select<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: SelectProps<T>) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value as T)}
      className={cx(
        'h-9 rounded-lg border border-line bg-surface px-2.5 text-sm text-text',
        'hover:bg-surface-hover focus-visible:border-accent',
        className,
      )}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

// ---------------------------------------------------------------------------
// Menu
// ---------------------------------------------------------------------------

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  onSelect(): void;
  destructive?: boolean;
  disabled?: boolean;
  /** Renders a divider above this item. */
  separated?: boolean;
}

interface MenuPlacement {
  top: number;
  left: number;
}

/** Space between the trigger and the menu, and between the menu and the window edge. */
const MENU_GAP = 4;
const MENU_MARGIN = 8;

/**
 * A dropdown menu anchored to its trigger.
 *
 * Rendered through a portal with `position: fixed`, so a scroll container can
 * never clip it — every track list is one, and a menu opened on the last
 * visible row used to be cut off at the bottom of the list. It opens upward
 * when there is no room below the trigger, and is pulled inside the window
 * horizontally.
 *
 * On touch devices it is a bottom sheet instead. A 200 px dropdown under a
 * fingertip is hard to hit and hard to read, and a sheet is what the
 * platform's own menus look like; the rows are taller there to match.
 *
 * Deliberately not a full menu widget: it closes on Escape, on an outside
 * press, on scroll and on selection, and moves focus with the arrow keys.
 */
export function Menu({
  trigger,
  items,
  align = 'end',
  title,
  subtitle,
}: {
  trigger: (props: {
    open: boolean;
    toggle(): void;
    ref: React.Ref<HTMLButtonElement>;
    /** Spread onto the trigger so assistive tech knows it opens a menu. */
    'aria-haspopup': 'menu';
    'aria-expanded': boolean;
  }) => ReactNode;
  items: MenuItem[];
  align?: 'start' | 'end';
  /** Shown at the top of the touch sheet, e.g. the track's title. */
  title?: string;
  subtitle?: string;
}) {
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [placement, setPlacement] = useState<MenuPlacement | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    setPlacement(null);
  }, []);

  const toggle = useCallback(() => {
    setOpen((value) => {
      // Decided at open time rather than cached, so a tablet docked to a
      // keyboard gets the dropdown.
      if (!value) setSheet(isTouchPrimary());
      return !value;
    });
  }, []);

  // Place the dropdown once it exists and has a size to measure. Until this
  // runs it is rendered invisible, so nothing flashes at (0, 0).
  useLayoutEffect(() => {
    if (!open || sheet) return;
    const anchor = triggerRef.current;
    const list = listRef.current;
    if (!anchor || !list) return;
    const rect = anchor.getBoundingClientRect();
    const width = list.offsetWidth;
    const height = list.offsetHeight;
    const spaceBelow = window.innerHeight - rect.bottom - MENU_MARGIN;
    const spaceAbove = rect.top - MENU_MARGIN;
    const up = height + MENU_GAP > spaceBelow && spaceAbove > spaceBelow;
    const top = up
      ? Math.max(MENU_MARGIN, rect.top - MENU_GAP - height)
      : Math.min(
          rect.bottom + MENU_GAP,
          Math.max(MENU_MARGIN, window.innerHeight - MENU_MARGIN - height),
        );
    const preferred = align === 'end' ? rect.right - width : rect.left;
    const left = clamp(
      preferred,
      MENU_MARGIN,
      Math.max(MENU_MARGIN, window.innerWidth - MENU_MARGIN - width),
    );
    setPlacement({ top, left });
  }, [open, sheet, align, items.length]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (listRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        triggerRef.current?.focus();
      }
    };
    // A fixed menu does not follow its anchor when the list underneath
    // scrolls, so it closes rather than drifting away from its row.
    const onScroll = (event: Event) => {
      if (listRef.current?.contains(event.target as Node)) return;
      close();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    // Focus the first item so the keyboard path works without a mouse. Not on
    // the sheet: focusing there scrolls the page behind it on some phones.
    if (!sheet) {
      listRef.current?.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
    }
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
    };
  }, [open, sheet, close]);

  const move = (event: React.KeyboardEvent, direction: 1 | -1) => {
    event.preventDefault();
    const buttons = [
      ...(listRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? []),
    ];
    if (buttons.length === 0) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = (index + direction + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };

  const onListKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown') move(event, 1);
    if (event.key === 'ArrowUp') move(event, -1);
  };

  // The portal keeps the menu outside the row in the DOM, but React still
  // bubbles its events to the row component — and a row's "tap to play" would
  // treat a tap on a menu item as a tap on the row.
  const swallow = (event: React.SyntheticEvent) => event.stopPropagation();

  const renderItems = (dense: boolean) =>
    items.map((item, index) => (
      <div key={`${item.label}-${index}`}>
        {item.separated && <div className="my-1 h-px bg-line" />}
        <button
          type="button"
          role="menuitem"
          disabled={item.disabled}
          onClick={() => {
            close();
            item.onSelect();
          }}
          className={cx(
            'flex w-full items-center rounded-lg text-left transition',
            'disabled:cursor-not-allowed disabled:opacity-40',
            dense ? 'gap-2.5 px-2.5 py-2 text-sm' : 'min-h-[48px] gap-3.5 px-3 text-[15px]',
            item.destructive
              ? 'text-danger hover:bg-danger/10 active:bg-danger/15'
              : 'text-text hover:bg-surface-hover active:bg-surface-active',
          )}
        >
          {item.icon && (
            <span className={cx('shrink-0', item.destructive ? 'text-danger' : 'text-muted')}>
              {item.icon}
            </span>
          )}
          <span className="truncate">{item.label}</span>
        </button>
      </div>
    ));

  let popup: ReactNode = null;
  if (open && sheet) {
    popup = (
      <div
        className="fixed inset-0 z-[70] flex flex-col justify-end bg-black/55 animate-fade-in"
        onClick={swallow}
        onDoubleClick={swallow}
      >
        <div
          ref={listRef}
          role="menu"
          aria-label={title ?? 'Actions'}
          onKeyDown={onListKeyDown}
          className="mx-scroll max-h-[80vh] rounded-t-2xl border-t border-line bg-bg-elevated shadow-pop animate-sheet-up"
          style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 0.5rem)' }}
        >
          <div className="mx-auto mt-2 h-1 w-9 rounded-full bg-line-strong" aria-hidden="true" />
          {title && (
            <div className="px-5 pb-1 pt-3">
              <p className="truncate text-sm font-semibold text-text">{title}</p>
              {subtitle && <p className="truncate text-xs text-muted">{subtitle}</p>}
            </div>
          )}
          <div className="p-2">{renderItems(false)}</div>
        </div>
      </div>
    );
  } else if (open) {
    popup = (
      <div
        ref={listRef}
        role="menu"
        aria-label={title ?? 'Actions'}
        onKeyDown={onListKeyDown}
        onClick={swallow}
        onDoubleClick={swallow}
        style={{
          position: 'fixed',
          top: placement?.top ?? 0,
          left: placement?.left ?? 0,
          visibility: placement ? 'visible' : 'hidden',
        }}
        className={cx(
          'z-[70] min-w-52 max-w-[calc(100vw-1rem)] overflow-hidden rounded-xl border border-line',
          'bg-bg-elevated p-1 shadow-pop',
          placement && 'animate-slide-up',
        )}
      >
        {renderItems(true)}
      </div>
    );
  }

  return (
    <>
      {trigger({
        open,
        toggle,
        ref: triggerRef,
        'aria-haspopup': 'menu',
        'aria-expanded': open,
      })}
      {popup && createPortal(popup, document.body)}
    </>
  );
}

// ---------------------------------------------------------------------------
// Section header
// ---------------------------------------------------------------------------

export function SectionHeader({
  title,
  subtitle,
  action,
  className,
}: {
  title: string;
  subtitle?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx('flex items-end justify-between gap-4', className)}>
      <div className="min-w-0">
        <h2 className="text-lg font-semibold tracking-tight text-text">{title}</h2>
        {subtitle && <p className="mt-0.5 text-xs text-muted">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}
