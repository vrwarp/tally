/**
 * The reset that costs a reflow, counted.
 *
 * jsdom lays nothing out, so the reflow itself is not observable here — but the
 * write that forces one is, and "no write unless somebody scrolled" is the
 * whole of the claim.
 */
import { useRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@/test/rtl';
import { useScrollReset } from '@/kiosk/components/useScrollReset';

function List({ buffer }: { buffer: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const onScroll = useScrollReset(ref, buffer);
  return <div ref={ref} onScroll={onScroll} data-testid="list" />;
}

/** Stands in for the engine: a scroll position, and a tally of who wrote it. */
function watchScrollTop(element: HTMLElement, at: number) {
  const write = vi.fn((next: number) => {
    at = next;
  });
  Object.defineProperty(element, 'scrollTop', { configurable: true, get: () => at, set: write });
  return write;
}

describe('useScrollReset', () => {
  it('writes nothing while nobody has scrolled', () => {
    const view = render(<List buffer="" />);
    const write = watchScrollTop(screen.getByTestId('list'), 0);
    for (const buffer of ['R', 'RA', 'RAM']) view.rerender(<List buffer={buffer} />);
    expect(write).not.toHaveBeenCalled();
  });

  it('takes a scrolled list back to the top on the next letter, once', () => {
    const view = render(<List buffer="R" />);
    const list = screen.getByTestId('list');
    const write = watchScrollTop(list, 120);
    fireEvent.scroll(list);
    expect(write).not.toHaveBeenCalled();

    view.rerender(<List buffer="RA" />);
    expect(list.scrollTop).toBe(0);
    view.rerender(<List buffer="RAM" />);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('leaves a list somebody has scrolled back up alone', () => {
    const view = render(<List buffer="R" />);
    const list = screen.getByTestId('list');
    const write = watchScrollTop(list, 120);
    fireEvent.scroll(list);
    list.scrollTop = 0;
    fireEvent.scroll(list);
    write.mockClear();

    view.rerender(<List buffer="RA" />);
    expect(write).not.toHaveBeenCalled();
  });
});
