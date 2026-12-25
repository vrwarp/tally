/**
 * How often the preview asks the canvas how wide something is.
 *
 * jsdom has no canvas, so this hands it one that answers by arithmetic and
 * counts the questions. The layout itself is `lib/labelRender.test.ts`.
 */
import { render, screen } from '@/test/rtl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LabelPreview } from '@/features/events/LabelPreview';
import type { LabelTemplate } from '@/lib/labelTemplate';

const asked: string[] = [];

beforeEach(() => {
  asked.length = 0;
  const context = {
    font: '',
    measureText(text: string) {
      asked.push(`${this.font}|${text}`);
      const px = Number(/(\d+(?:\.\d+)?)px/.exec(this.font)?.[1] ?? 0);
      return { width: text.length * px * 0.6 };
    },
    setTransform: () => {},
    fillRect: () => {},
    fillText: () => {},
    translate: () => {},
    rotate: () => {},
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => context as unknown as null,
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

const line = (text: string) =>
  ({ text, size: 'xl', bold: true, align: 'center', requiresValue: false }) as const;

describe('LabelPreview', () => {
  it('measures a line once per size, however many lines it has to drop', () => {
    const template = {
      lines: Array.from({ length: 6 }, (_, at) => line(`{{firstName}} ${at}`)),
      copies: 1,
    } as unknown as LabelTemplate;

    render(<LabelPreview template={template} box={{ width: 696, height: 271 }} />);

    // It did overflow, which is what makes it lay out more than once.
    expect(screen.getByText(/line/i)).toBeInTheDocument();
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked).size).toBe(asked.length);
  });
});
