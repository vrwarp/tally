/**
 * What the sticker will look like, drawn by the code that will draw it.
 *
 * Not a mock-up. The layout comes from `lib/labelRender.ts`, which is the same
 * module the kiosk's worker calls, so the decisions a leader needs to see before
 * a parent does — a long name shrinking, a line wrapping, a line dropped off the
 * bottom because it would not fit — are the decisions that will actually be
 * made. A hand-drawn approximation would agree with the printer right up until
 * it mattered.
 *
 * The differences from the kiosk are deliberate and both are about scale rather
 * than about layout. This measures on a DOM canvas instead of an
 * `OffscreenCanvas` in a worker, because there is nothing to keep responsive
 * here. And it draws at screen size rather than at 300 dpi, by laying out in
 * printer dots and then scaling the context — so the geometry is identical and
 * only the ruler changes.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { labelFont, layoutLabel, type LabelBox, type MeasureText } from '@/lib/labelRender';
import type { LabelTemplate, LabelTokenValues } from '@/lib/labelTemplate';
import { sampleValues, type SampleStrings } from '@/features/events/labelSamples';
import { useTranslations } from 'use-intl';

/** How wide the preview is drawn, in CSS pixels. */
const PREVIEW_WIDTH_PX = 320;

export function LabelPreview({
  template,
  values,
  box,
  rotated = false,
  className,
}: {
  template: LabelTemplate;
  /** Defaults to the full sample child — see `labelSamples.ts`. */
  values?: LabelTokenValues;
  /** The media to preview against, in printer dots. */
  box: LabelBox;
  /**
   * Draw the label turned a quarter turn, the way the kiosk would print it.
   *
   * Shown the way it comes off the roll rather than the way it was laid out —
   * a leader ticking "along the tape" wants to see a long thin sticker, not the
   * same upright one relabelled.
   */
  rotated?: boolean;
  className?: string;
}) {
  const t = useTranslations('Events');
  const tLabel = useTranslations('LabelTemplate');
  const shown = values ?? sampleValues(tLabel as unknown as SampleStrings);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [notes, setNotes] = useState<{ dropped: number; scaled: boolean }>({
    dropped: 0,
    scaled: false,
  });

  // Serialised so the effect re-runs when a line's text changes, not only when
  // the array identity does — the editor rebuilds this object on every keystroke
  // either way, but depending on the identity would hide a mutation.
  const key = useMemo(
    () => JSON.stringify([template, shown, box, rotated]),
    [template, shown, box, rotated],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    /*
     * Each line measured once per size, for this drawing only.
     *
     * A label that overflows is laid out again for the squeeze and again for
     * every line it drops, and each of those walks every line back down from
     * its full size a dot at a time — asking the canvas the same questions, a
     * font change apiece, on every letter typed into the designer. Not kept
     * between drawings: a font that arrives in the meantime changes the answers.
     */
    const widths = new Map<string, number>();
    const measure: MeasureText = (text, fontPx, bold) => {
      const font = labelFont(fontPx, bold);
      const asked = `${font}|${text}`;
      const known = widths.get(asked);
      if (known !== undefined) return known;
      ctx.font = font;
      const { width } = ctx.measureText(text);
      widths.set(asked, width);
      return width;
    };

    // Measured unscaled, in dots, so the layout sees the same numbers the
    // printer will. The transforms below only change how it is painted.
    const layout = layoutLabel(template, shown, box, measure);

    /*
     * The sticker's two dimensions, swapped when it is turned — the same
     * arithmetic `drawLabel` does for the raster, for the same reason. `across`
     * is the roll's width and `along` is how much tape it takes.
     */
    const across = rotated ? layout.height : layout.width;
    const along = rotated ? layout.width : layout.height;
    // Fitted to the width on screen rather than to the roll's, so a rotated
    // label — which is wider than it is tall — is not drawn microscopically.
    const scale = PREVIEW_WIDTH_PX / across;

    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(across * scale * ratio);
    canvas.height = Math.round(along * scale * ratio);
    canvas.style.width = `${Math.round(across * scale)}px`;
    canvas.style.height = `${Math.round(along * scale)}px`;

    ctx.setTransform(scale * ratio, 0, 0, scale * ratio, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, across, along);

    if (rotated) {
      ctx.translate(across, 0);
      ctx.rotate(Math.PI / 2);
    }

    ctx.fillStyle = '#000000';
    ctx.textBaseline = 'alphabetic';
    for (const draw of layout.draws) {
      ctx.font = labelFont(draw.fontPx, draw.bold);
      ctx.textAlign = draw.align === 'center' ? 'center' : draw.align;
      ctx.fillText(draw.text, draw.x, draw.y);
    }

    // The same object when nothing under the label changed, so that a letter
    // typed into it does not draw this component twice.
    setNotes((was) =>
      was.dropped === layout.droppedLines && was.scaled === layout.scaledToFit
        ? was
        : { dropped: layout.droppedLines, scaled: layout.scaledToFit },
    );
    // `key` stands in for the objects it serialises.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return (
    <div className={className}>
      <canvas
        ref={canvasRef}
        // A white sticker on a dark form needs an edge, or it reads as a hole.
        className="rounded-sm shadow-md ring-1 ring-ink-700"
        role="img"
        aria-label={t('labelPreviewAria')}
      />
      {/*
        * Said out loud, because the alternative is a leader designing a
        * four-line label, seeing three, and not knowing which rule did it.
        */}
      {notes.dropped > 0 ? (
        <p className="pt-2 text-xs leading-snug text-warn-400">
          {t('labelDropped', { count: notes.dropped })}
        </p>
      ) : notes.scaled ? (
        <p className="pt-2 text-xs leading-snug text-ink-500">
          {t('labelScaledDown')}
        </p>
      ) : null}
    </div>
  );
}
