"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { GLOSSARY } from "@/lib/glossary";

/** Отступ от края экрана, чтобы карточка не липла к нему вплотную. */
const MARGIN = 8;
/** Задержка перед скрытием: столько есть, чтобы увести курсор на ссылку. */
const HIDE_DELAY_MS = 160;

interface Box { left: number; top: number }

/**
 * Термин с расшифровкой по наведению.
 *
 * Два решения, которые стоит объяснить.
 *
 * Карточка рисуется порталом в body, а не рядом с термином. Термины стоят
 * в заголовках таблиц и внутри карточек с прокруткой — соседняя по DOM
 * подсказка обрезалась бы их границами.
 *
 * Карточка не прозрачна для мыши и держится ещё мгновение после ухода
 * курсора. Обычный тултип делают pointer-events: none, но в нём тогда
 * нельзя кликнуть ссылку — а ссылка здесь половина смысла.
 */
export function Term({
  id,
  children,
  className,
}: {
  id: string;
  children?: ReactNode;
  className?: string;
}) {
  const entry = GLOSSARY[id];
  const anchor = useRef<HTMLSpanElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const open = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const r = anchor.current?.getBoundingClientRect();
    if (r) setBox({ left: r.left, top: r.bottom + 6 });
  }, []);

  const close = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setBox(null), HIDE_DELAY_MS);
  }, []);

  // Размер карточки известен только после отрисовки, поэтому сначала
  // ставим её под термином, а затем, если она вылезла за экран,
  // сдвигаем влево или поднимаем над термином.
  useLayoutEffect(() => {
    if (!box || !card.current || !anchor.current) return;
    const c = card.current.getBoundingClientRect();
    const a = anchor.current.getBoundingClientRect();
    let { left, top } = box;
    let moved = false;

    if (left + c.width > window.innerWidth - MARGIN) {
      left = Math.max(MARGIN, window.innerWidth - MARGIN - c.width);
      moved = true;
    }
    if (top + c.height > window.innerHeight - MARGIN) {
      top = Math.max(MARGIN, a.top - 6 - c.height);
      moved = true;
    }
    if (moved) setBox({ left, top });
  }, [box]);

  // Прокрутка уводит термин из-под карточки — проще закрыть, чем гнаться.
  useEffect(() => {
    if (!box) return;
    const hide = () => setBox(null);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [box]);

  if (!entry) return <>{children ?? id}</>;

  return (
    <>
      <span
        ref={anchor}
        className={className ? `term ${className}` : "term"}
        tabIndex={0}
        role="button"
        aria-label={`${entry.term}: ${entry.short}`}
        onMouseEnter={open}
        onMouseLeave={close}
        onFocus={open}
        onBlur={close}
        onKeyDown={(e) => {
          if (e.key === "Escape") setBox(null);
        }}
      >
        {children ?? entry.term}
      </span>
      {mounted && box
        ? createPortal(
            <div
              ref={card}
              className="gloss"
              style={{ left: box.left, top: box.top }}
              onMouseEnter={open}
              onMouseLeave={close}
            >
              <div className="g-term">{entry.term}</div>
              <p className="g-short">{entry.short}</p>
              {entry.detail ? <p className="g-detail">{entry.detail}</p> : null}
              {entry.rule ? <p className="g-rule">{entry.rule}</p> : null}
              <div className="g-links">
                <Link href={`/glossary#${id}`}>Все термины →</Link>
                {(entry.links ?? []).map((l) =>
                  l.href.startsWith("/") ? (
                    <Link key={l.href} href={l.href}>{l.label}</Link>
                  ) : (
                    <a key={l.href} href={l.href} target="_blank" rel="noreferrer noopener">
                      {l.label} ↗
                    </a>
                  ),
                )}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
